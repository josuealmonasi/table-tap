import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { actor, flush, order, refused, restaurant, row, value } from "./fixtures.mjs";
import { shift } from "./shifts.mjs";

const ticket = {
  subtotal: 80, service_fee: 0, discount: 0, tip: 20, total: 100, currency: "MXN", tax_pct: 0,
  items: [{ name: "Contract dish", price: 80, qty: 1 }],
  ticket_email_skip: true,
};

function ledger(db, tenant, ref) {
  return db.query(`select amount::int, tip::int, created_at, cash_shift_id, method
    from payments where restaurant_id = $1 and order_id = $2`, [tenant, ref]);
}

async function assertNoSale(db, tenant, ref) {
  assert.equal((await ledger(db, tenant, ref)).rowCount, 0);
  assert.equal(await value(db, "select count(*)::int as value from orders where id = $1", [ref]), 0);
}

function signedReceipt(db, tenant, ref, at, { body = ticket, manager = null, reason = null } = {}) {
  return value(db, `select record_offline_receipt_v1($1, $2, $3, 'cash', $4, $5, null, '[]', $6, $7, $8,
      case when $6::text is null then 'signed' else 'manager_attested' end) as value`,
  [tenant, ref, body, actor, at, manager, reason, at.toISOString()]);
}

export const saleCases = [
  ["settle_offline_sale_v3", async db => {
    const { id: tenant } = await restaurant(db);
    const sale = await order(db, tenant, { status: "pending_payment", tip: 20 });
    const at = new Date(Date.now() - 60_000);
    const settle = () => value(db, "select settle_offline_sale_v3($1, $2, 'cash', $3, $4, 'received') as value",
      [tenant, sale, actor, at]);
    assert.equal(await settle(), true);
    await flush(db);
    await refused(db, "not_owed", settle);
    assert.deepEqual((await ledger(db, tenant, sale)).rows, [
      { amount: 100, tip: 20, created_at: at, cash_shift_id: null, method: "cash" },
    ]);
    assert.deepEqual(await row(db, "select status, paid, pay_method from orders where id = $1", [sale]),
      { status: "received", paid: true, pay_method: "cash" });
  }],
  ["record_offline_sale_v3", async db => {
    const { id: tenant } = await restaurant(db);
    const { id: foreign } = await restaurant(db);
    const now = Date.now();
    const at = new Date(now - 3_600_000);
    const opened = new Date(now - 7_200_000);
    const closed = new Date(now - 1_800_000);
    const closedShift = await shift(db, tenant, opened, closed);
    await db.query("update restaurants set currency = 'USD' where id = $1", [tenant]);
    const wrongCurrency = await shift(db, tenant, opened, closed);
    await db.query("update restaurants set currency = 'MXN' where id = $1", [tenant]);
    const foreignShift = await shift(db, foreign, opened);
    const openShift = await shift(db, tenant, closed);
    const revision = await value(db, "select offline_pricing_revision_v1($1) as value", [tenant]);
    const record = (ref, shiftId, saleTime = at) => value(db,
      `select record_offline_sale_v3($1, $2, $3, 'cash', $4, $5, null, '[]',
        null, null, null, 'signed', $6, $7) as value`, [tenant, ref, ticket, actor, saleTime, revision, shiftId]);

    for (const shiftId of [randomUUID(), foreignShift, wrongCurrency]) {
      const ref = randomUUID();
      assert.equal((await record(ref, shiftId)).outcome, "shift_mismatch");
      await assertNoSale(db, tenant, ref);
    }
    const outside = randomUUID();
    assert.equal((await record(outside, closedShift, new Date(now - 10_000))).outcome, "shift_mismatch");
    await assertNoSale(db, tenant, outside);
    const held = randomUUID();
    assert.equal((await record(held, closedShift)).outcome, "shift_closed");
    await assertNoSale(db, tenant, held);

    const ref = randomUUID();
    const collected = new Date(now - 60_000);
    assert.equal((await record(ref, openShift, collected)).outcome, "settled");
    await flush(db);
    const replay = await record(ref, closedShift, collected);
    assert.equal(replay.outcome, "settled");
    assert.equal(replay.repeat, true);
    assert.deepEqual((await ledger(db, tenant, ref)).rows, [
      { amount: 100, tip: 20, created_at: collected, cash_shift_id: openShift, method: "cash" },
    ]);
  }],
];

export const auditCases = [
  ["record_offline_receipt_v1", async db => {
    const { id: tenant } = await restaurant(db);
    const ref = randomUUID();
    const managerId = randomUUID();
    const manager = `contract-${managerId}@example.invalid`;
    await db.query("insert into auth.users(id, email, aud, role) values ($1, $2, 'authenticated', 'authenticated')", [managerId, manager]);
    await db.query("update restaurants set owner_id = $2 where id = $1", [tenant, managerId]);
    const queued = await value(db, "select queue_offline_sale($1, $2, $3, $4, 'MXN', $4, 'Contract fixture') as value", [
      tenant, ref, {
        posRef: ref, restaurantId: tenant, method: "cash",
        offline: { subtotal: 80, serviceFee: 0, discount: 0, tip: 20, total: 100 },
      }, actor,
    ]);
    assert.equal(queued.queued, true);
    const at = new Date(Date.now() - 60_000);
    const reason = "Verified contract receipt";
    await refused(db, "manager approval required", () => signedReceipt(db, tenant, ref, at));
    await refused(db, "held receipt changed", () => signedReceipt(db, tenant, ref, at, {
      body: { ...ticket, subtotal: 81, total: 101 }, manager, reason,
    }));
    await assertNoSale(db, tenant, ref);
    const accept = () => signedReceipt(db, tenant, ref, at, { manager, reason });
    assert.equal((await accept()).outcome, "settled");
    await flush(db);
    assert.equal((await accept()).repeat, true);
    assert.deepEqual(await row(db, `select o.offline_collector, o.offline_authority, o.offline_approved_by, o.offline_recovery_reason,
      o.offline_original_at, q.approved_by, q.approved_at is not null as approved
      from orders o join offline_sale_queue q on q.restaurant_id = o.restaurant_id and q.pos_ref = o.pos_ref
      where o.id = $1`, [ref]), {
      offline_collector: actor, offline_authority: "manager_attested", offline_approved_by: manager, offline_recovery_reason: reason,
      offline_original_at: at.toISOString(), approved_by: manager, approved: true,
    });
    assert.deepEqual((await ledger(db, tenant, ref)).rows, [
      { amount: 100, tip: 20, created_at: at, cash_shift_id: null, method: "cash" },
    ]);
  }],
  ["guard_offline_audit", async db => {
    const { id: tenant } = await restaurant(db);
    await refused(db, "offline approval is private", () => db.query(
      "insert into orders (restaurant_id, offline_approved_by) values ($1, $2)", [tenant, actor]));
    const sale = randomUUID();
    const at = new Date(Date.now() - 60_000);
    assert.equal((await signedReceipt(db, tenant, sale, at)).outcome, "settled");
    await flush(db);
    // Separate requests have separate transactions. Clear the prior writer's transaction-local marker.
    await db.query("select set_config('tabletap.offline_audit_writer', '', true)");
    await refused(db, "offline approval is immutable", () => db.query(
      "update orders set offline_approved_by = $2 where id = $1", [sale, actor]));
    assert.deepEqual(await row(db, "select offline_authority, offline_collector, offline_approved_by from orders where id = $1", [sale]),
      { offline_authority: "signed", offline_collector: actor, offline_approved_by: null });
  }],
];
