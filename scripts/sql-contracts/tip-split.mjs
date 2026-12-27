import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { actor, flush, order, refused, restaurant, row, value } from "./fixtures.mjs";
import { login } from "./pickup.mjs";
import { shift } from "./shifts.mjs";

// The tips of a closed shift, shared among the people who worked it: which
// payments belong to it, and that what is shared is exactly what was taken.

const FIRST = ["2025-03-02T10:00:00Z", "2025-03-02T18:00:00Z"];
const SECOND = ["2025-03-03T10:00:00Z", "2025-03-03T18:00:00Z"];

/** A paid order with a tip, and the payment that settled it. */
async function tipped(db, tenant, at, tip, { method = "card", bound = null } = {}) {
  return value(db, `insert into payments (restaurant_id, amount, tip, method, actor_email, cash_shift_id, created_at, recorded_at)
    values ($1, 100 + $2::numeric, $2, $3, $4, $5, $6, $6) returning id as value`,
  [tenant, tip, method, method === "cash" ? actor : null, bound, at]);
}

const pool = (db, tenant, id) => value(db, "select tip_pool_v1($1, $2) as value", [tenant, id]);
const save = (db, tenant, id, by, shares, cents, { basis = "equal", replaces = null, ref = randomUUID() } = {}) =>
  value(db, "select save_tip_split_v1($1, $2, $3, 'manager@example.invalid', $4, $5, $6, $7, $8) as value",
    [tenant, id, by, basis, JSON.stringify(shares), cents, replaces, ref]);
const amounts = async (db, id) => (await db.query(
  "select name, amount_cents::int as cents from tip_split_shares where split_id = $1 order by position", [id])).rows;

export const tipSplitCases = [
  ["the tips of a shift: cash and card, the gap before it, and nobody else's", async db => {
    const { id: tenant } = await restaurant(db);
    const { id: other } = await restaurant(db);
    const first = await shift(db, tenant, ...FIRST);
    const second = await shift(db, tenant, ...SECOND);
    await tipped(db, tenant, "2025-03-02T09:00:00Z", 1); // before the first shift ever: nobody's
    await tipped(db, tenant, "2025-03-02T12:00:00Z", 10, { method: "cash", bound: first });
    await tipped(db, tenant, "2025-03-02T13:00:00Z", 20.5);
    await tipped(db, tenant, "2025-03-02T18:00:00Z", 2); // the instant it closed
    // Rung in the first, posted after it closed: still the first's.
    await tipped(db, tenant, "2025-03-02T18:05:00Z", 4, { method: "cash", bound: first });
    await tipped(db, tenant, "2025-03-02T20:00:00Z", 8); // between both: the second's
    await tipped(db, tenant, "2025-03-03T11:00:00Z", 16);
    // Taken in another currency: a payment is stamped with the restaurant's own.
    await db.query("update restaurants set currency = 'USD' where id = $1", [tenant]);
    await tipped(db, tenant, "2025-03-03T11:00:00Z", 100);
    await db.query("update restaurants set currency = 'MXN' where id = $1", [tenant]);
    await tipped(db, other, "2025-03-03T11:00:00Z", 100);
    assert.deepEqual(await pool(db, tenant, first), { currency: "MXN", cash_cents: 1400, card_cents: 2250, before_cents: 0, pool_cents: 3650 });
    assert.deepEqual(await pool(db, tenant, second), { currency: "MXN", cash_cents: 0, card_cents: 2400, before_cents: 800, pool_cents: 2400 });
    assert.equal(await pool(db, other, first), null);
    // An open shift has no pool yet; a long break does not sweep up old tips.
    const open = await shift(db, tenant, "2025-04-20T10:00:00Z");
    assert.equal(await pool(db, tenant, open), null);
    await tipped(db, tenant, "2025-03-20T10:00:00Z", 50);
    const late = await value(db, `update cash_shifts set closed_at = '2025-04-20T12:00:00Z', closed_by = 'x', counted_cash = 0
      where id = $1 returning id as value`, [open]);
    assert.equal((await pool(db, tenant, late)).pool_cents, 0);
  }],
  ["a tip given back leaves the shift that took it", async db => {
    const { id: tenant } = await restaurant(db);
    const first = await shift(db, tenant, ...FIRST);
    const second = await shift(db, tenant, ...SECOND);
    // The order is cancelled by its own writer; the receipt then arrives as
    // history, so the test can vary the return.
    const sale = await order(db, tenant, { total: 110, tip: 10 });
    const { adjustment } = await value(db, "select prepare_order_refund($1, $2, $3, '[]', false, null, null, null) as value", [tenant, sale, actor]);
    await db.query("select set_config('tabletap.allocation_writer', '', true), set_config('tabletap.allocation_origin', 'fixture_history', true)");
    const payment = await value(db, `insert into payments (restaurant_id, order_id, amount, tip, method, actor_email, created_at)
      values ($1, $2, 110, 10, 'cash', $3, '2025-03-02T12:00:00Z') returning id as value`, [tenant, sale, actor]);
    await flush(db);
    const allocation = await value(db, "select id as value from payment_allocations where payment_id = $1", [payment]);
    const operation = await value(db, `insert into refund_operations (restaurant_id, adjustment_id, source, amount, tip, currency, status)
      values ($1, $2, 'cash', 44, 4, 'MXN', 'pending') returning id as value`, [tenant, adjustment]);
    await db.query(`insert into refund_allocations (restaurant_id, operation_id, allocation_id, amount, tip) values ($1, $2, $3, 44, 4)`,
      [tenant, operation, allocation]);
    assert.equal((await pool(db, tenant, first)).pool_cents, 1000);
    await db.query("update refund_operations set status = 'succeeded', completed_at = $2, payout_actor = $3 where id = $1",
      [operation, "2025-03-03T12:00:00Z", actor]);
    assert.equal((await pool(db, tenant, first)).pool_cents, 600);
    assert.equal((await pool(db, tenant, second)).pool_cents, 0);
  }],
  ["a split shares every cent, once, and only among the staff", async db => {
    const { id: tenant } = await restaurant(db);
    const { id: other } = await restaurant(db);
    const manager = await login(db, tenant, "manager");
    const waiter = await login(db, tenant, "waiter");
    const cook = await login(db, tenant, "kitchen");
    const partner = await login(db, tenant, "owner");
    const stranger = await login(db, other, "waiter");
    const id = await shift(db, tenant, ...FIRST);
    await tipped(db, tenant, "2025-03-02T12:00:00Z", 100);
    await db.query("insert into profiles (user_id, full_name) values ($1, 'Ana') on conflict (user_id) do update set full_name = 'Ana'", [waiter]);

    const people = [{ user_id: waiter, name: "forged" }, { user_id: cook }, { name: " Luis " }];
    const ref = randomUUID();
    const done = await save(db, tenant, id, manager, people, 10000, { ref });
    assert.equal(done.outcome, "saved");
    const shares = await amounts(db, done.id);
    assert.deepEqual(shares.map(s => s.cents), [3334, 3333, 3333]);
    assert.equal(shares[0].name, "Ana");
    assert.equal(shares[2].name, "Luis");
    // The same request again answers the same split; a second one is refused
    // unless it names the split it replaces.
    assert.deepEqual(await save(db, tenant, id, manager, people, 10000, { ref }), { outcome: "saved", id: done.id, replayed: true });
    assert.equal((await save(db, tenant, id, manager, people, 10000)).outcome, "changed");
    assert.equal((await save(db, tenant, id, manager, people, 9999, { replaces: done.id })).outcome, "changed");
    const hours = [{ user_id: waiter, units: 800 }, { user_id: cook, units: 450 }, { name: "Luis", units: 25 }];
    const redone = await save(db, tenant, id, manager, hours, 10000, { basis: "hours", replaces: done.id });
    assert.deepEqual((await amounts(db, redone.id)).map(s => s.cents), [6275, 3529, 196]);
    assert.equal(await value(db, "select count(*)::int as value from tip_splits where shift_id = $1 and replaced_at is null", [id]), 1);

    const listed = await row(db, "select * from tip_shifts_v1($1, '2025-03-01')", [tenant]);
    assert.equal(listed.split.id, redone.id);
    assert.equal(listed.split.shares.length, 3);

    const again = (by, shares, basis) => () => save(db, tenant, id, by, shares, 10000, { replaces: redone.id, ...(basis ? { basis } : {}) });
    await refused(db, "tip_split_refused:role", again(waiter, people));
    await refused(db, "tip_split_refused:role", again(stranger, people));
    await refused(db, "tip_split_refused:person", again(manager, [{ user_id: stranger }]));
    await refused(db, "tip_split_refused:person", again(manager, [{ user_id: partner }]));
    await refused(db, "tip_split_refused:person", again(manager, [{ name: "  " }]));
    await refused(db, "tip_split_refused:shares", again(manager, []));
    await refused(db, "tip_split_refused:shares", again(manager, people, "salary"));
    await refused(db, "tip_split_refused:ref", async () => {
      const next = await shift(db, tenant, ...SECOND);
      await save(db, tenant, next, manager, people, 10000, { ref });
    });
    // Somebody who left keeps their line, by name.
    await db.query("delete from auth.users where id = $1", [cook]);
    assert.equal((await amounts(db, redone.id)).length, 3);
  }],
];
