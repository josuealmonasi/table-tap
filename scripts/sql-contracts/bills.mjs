import assert from "node:assert/strict";
import { actor, flush, order, restaurant, row, sitting, value } from "./fixtures.mjs";

async function bill(db, { locked = false, total = 100 } = {}) {
  const { id: tenant } = await restaurant(db);
  const place = await sitting(db, tenant);
  const sale = await order(db, tenant, { ...place, total });
  const split = await value(db, `insert into bill_splits (restaurant_id, session_id, shares, proposed_by, status, amount, locked_at)
    values ($1, $2, 2, 'diner-first', case when $3 then 'locked' else 'proposed' end,
      case when $3 then $4::numeric else 0 end, case when $3 then clock_timestamp() end) returning id as value`,
  [tenant, place.session, locked, total]);
  return { ...place, tenant, sale, split };
}

export const closeCase = ["close_divided_bill", async db => {
  const f = await bill(db, { locked: true });
  // Fund the sitting first so only the unpaid share can prevent closing.
  await db.query("select set_config('tabletap.allocation_writer', 'v1', true)");
  const { rows: [first, second] } = await db.query(`insert into payments (restaurant_id, session_id, amount, method, actor_email)
    values ($1, $2, 50, 'card', $3), ($1, $2, 50, 'card', $3) returning id`, [f.tenant, f.session, actor]);
  await db.query(`insert into bill_split_claims (split_id, share_no, diner, amount, payment_id, paid_at)
    values ($1, 0, 'diner-first', 50, $2, now()), ($1, 1, 'diner-second', 50, null, null)`, [f.split, first.id]);
  await flush(db);
  const close = () => value(db, "select close_divided_bill($1) as value", [f.split]);
  const state = () => row(db, `select s.status, o.paid from bill_splits s join orders o on o.session_id = s.session_id
    where s.id = $1 and o.id = $2`, [f.split, f.sale]);
  assert.equal(await close(), false);
  assert.deepEqual(await state(), { status: "locked", paid: false });
  await db.query("update bill_split_claims set paid_at = now(), payment_id = $2 where split_id = $1 and share_no = 1", [f.split, second.id]);
  assert.equal(await close(), true);
  await flush(db);
  assert.deepEqual(await state(), { status: "done", paid: true });
}];

export const splitCases = [
  ["join_bill_split", async db => {
    const f = await bill(db, { total: 100.01 });
    const other = await sitting(db, f.tenant);
    const join = (diner, table = f.table, session = f.session) => value(db,
      "select join_bill_split($1, $2, $3, $4, $5) as value", [f.split, diner, f.tenant, table, session]);
    const claims = () => db.query("select share_no, diner, amount::text from bill_split_claims where split_id = $1 order by share_no", [f.split]);
    assert.equal(await join("wrong-sitting", other.table, other.session), null);
    assert.equal((await claims()).rowCount, 0);
    assert.equal(await join("diner-first"), 0);
    assert.equal(await join("diner-first"), 0);
    assert.equal((await claims()).rowCount, 1);
    assert.equal(await value(db, "select status as value from bill_splits where id = $1", [f.split]), "proposed");
    assert.equal(await join("diner-second"), 1);
    assert.equal(await join("diner-third"), null);
    assert.deepEqual(await row(db, "select status, (amount * 100)::int as cents from bill_splits where id = $1", [f.split]),
      { status: "locked", cents: 10001 });
    const { rows } = await claims();
    assert.deepEqual(rows.map(r => [r.share_no, r.diner, Number(r.amount)]), [[0, "diner-first", 50.01], [1, "diner-second", 50]]);
  }],
  ["sitting_split_debt", async db => {
    const { id: tenant } = await restaurant(db);
    const place = await sitting(db, tenant);
    const sale = await order(db, tenant, { ...place, tip: 20, created: "2025-03-01T10:00:00Z" });
    const cutoff = "2025-03-01T12:00:00Z";
    await order(db, tenant, { ...place, created: cutoff });
    await order(db, tenant, { ...place, status: "pending_payment", created: "2025-03-01T11:00:00Z" });
    await order(db, tenant, { ...place, writtenOff: true, created: "2025-03-01T11:00:00Z" });
    await db.query("select set_config('tabletap.allocation_writer', 'v1', true)");
    await db.query(`insert into payments (restaurant_id, order_id, amount, tip, method, actor_email)
      values ($1, $2, 35, 5, 'cash', $3)`, [tenant, sale, actor]);
    await flush(db);
    assert.deepEqual(await row(db, "select * from sitting_split_debt($1, $2, $3, $4)", [tenant, place.session, place.table, cutoff]),
      { debt_cents: 6500, food_cents: 5000, currencies: 1, currency: "MXN", order_ids: [sale] });
  }],
];
