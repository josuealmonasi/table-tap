import assert from "node:assert/strict";
import { actor, code, flush, order, refused, restaurant, row, sitting, value } from "./fixtures.mjs";

export const loyaltyCase = ["attach_loyalty_card_v1", async db => {
  const { id: tenant } = await restaurant(db);
  const { id: other } = await restaurant(db);
  const sale = await order(db, tenant);
  const cancelled = await order(db, tenant, { status: "cancelled" });
  const paid = await order(db, tenant, { status: "completed", paid: true });
  const { session } = await sitting(db, tenant);
  await db.query("insert into loyalty_programs (restaurant_id, active) values ($1, true)", [tenant]);
  const makeCard = (restaurantId, key) => value(db, "insert into loyalty_cards (restaurant_id, code, goal) values ($1, $2, 8) returning id as value",
    [restaurantId, key]);
  const key = code();
  const foreignKey = code();
  const card = await makeCard(tenant, key);
  await makeCard(other, foreignKey);
  const attach = (input, orderId = null, sessionId = null) => value(db, "select attach_loyalty_card_v1($1, $2, $3, $4, $5) as value",
    [tenant, input, orderId, sessionId, actor]);
  const orderCard = id => value(db, "select loyalty_card_id as value from orders where id = $1", [id]);
  await refused(db, "invalid loyalty attachment", () => attach(key, sale, session));
  assert.equal((await attach(foreignKey, sale)).outcome, "unknown");
  assert.equal(await orderCard(sale), null);
  assert.equal((await attach(key, paid)).outcome, "paid");
  assert.equal((await attach(key, cancelled)).outcome, "gone");
  assert.equal(await orderCard(paid), null);
  assert.equal(await orderCard(cancelled), null);
  assert.equal((await attach(`${key.slice(0, 6)}-${key.slice(6)}`.toLowerCase(), sale)).outcome, "attached");
  assert.equal(await orderCard(sale), card);
  assert.equal((await attach(key, null, session)).outcome, "attached");
  assert.equal(await value(db, "select loyalty_card_id as value from table_sessions where id = $1", [session]), card);
}];

export const kitchenCases = [
  ["complete_when_paid", async db => {
    const { id: tenant } = await restaurant(db);
    const ready = await order(db, tenant, { status: "ready" });
    const preparing = await order(db, tenant, { status: "preparing" });
    assert.equal(await value(db, "select settle_orders_v2($1, $2, 'cash', $3, null, 200, 'MXN', true) as value",
      [tenant, [ready, preparing], actor]), 2);
    await flush(db);
    const state = id => row(db, "select status, paid from orders where id = $1", [id]);
    assert.deepEqual(await state(ready), { status: "completed", paid: true });
    assert.deepEqual(await state(preparing), { status: "preparing", paid: true });
  }],
  ["enqueue_kitchen_ticket", async db => {
    const { id: tenant } = await restaurant(db, { print: true });
    const { id: noPrinter } = await restaurant(db);
    const immediate = await order(db, tenant);
    const pending = await order(db, tenant, { status: "pending_payment" });
    const disabled = await order(db, noPrinter);
    const jobs = id => value(db, "select count(*)::int as value from print_jobs where order_id = $1 and kind = 'kitchen'", [id]);
    assert.equal(await jobs(immediate), 1);
    assert.equal(await jobs(pending), 0);
    assert.equal(await jobs(disabled), 0);
    await db.query("update orders set status = 'received' where id = $1", [pending]);
    assert.equal(await jobs(pending), 1);
    await db.query("update orders set status = 'preparing' where id = $1", [pending]);
    await db.query("update orders set status = 'received' where id = $1", [pending]);
    assert.equal(await jobs(pending), 1);
  }],
];
