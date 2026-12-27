import assert from "node:assert/strict";
import { login } from "./saldo-fixtures.mjs";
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
  ["kitchen_paper_needs_a_live_paid_for_order", async db => {
    const { id: tenant } = await restaurant(db, { print: true });
    const { id: other } = await restaurant(db);
    await db.query("update restaurants set print_token = $2 where id = $1", [tenant, `sql-${tenant}`]);
    const set = (id, status) => db.query("update orders set status = $2 where id = $1", [id, status]);
    const job = id => row(db, "select delivery_token, claimed_at, printed_at from print_jobs where order_id = $1", [id]);
    const claim = (token, place = tenant) => value(db, "select claim_kitchen_print_v1($1, $2) as value", [place, token]);
    const reprint = id => value(db, "select rearm_kitchen_print_v2($1, $2) as value", [tenant, id]);

    const sale = await order(db, tenant, { status: "pending_payment" });
    const cancelled = await order(db, tenant);
    await db.query("insert into print_jobs (restaurant_id, order_id) values ($1, $2)", [tenant, sale]);
    await set(cancelled, "cancelled");
    for (const id of [sale, cancelled]) {
      const { delivery_token: token } = await job(id);
      assert.equal(await reprint(id), false);
      assert.equal(await claim(token), false);
      assert.deepEqual(await job(id), { delivery_token: token, claimed_at: null, printed_at: null });
    }
    const { delivery_token: first } = await job(sale);
    await set(sale, "received");
    assert.equal(await claim(first, other), false);
    assert.equal(await claim(first), true);
    assert.equal(await claim(first), true);
    assert.equal(await reprint(sale), true);
    assert.equal(await claim(first), false);
    const { delivery_token: second } = await job(sale);
    assert.equal(await claim(second), true);
    await db.query("update print_jobs set printed_at = now() where order_id = $1", [sale]);
    assert.equal(await claim(second), false);
  }],
  ["kitchen_paper_belongs_to_the_printer_that_took_it", async db => {
    const { id: tenant } = await restaurant(db, { print: true });
    await db.query("update restaurants set print_token = $2 where id = $1", [tenant, `sql-${tenant}`]);
    const sale = await order(db, tenant);
    const job = () => row(db, "select delivery_token, claimed_by, consecutive_failures from print_jobs where order_id = $1", [sale]);
    const { delivery_token: token } = await job();
    const claim = device => value(db, "select claim_kitchen_print_v2($1, $2, $3) as value", [tenant, token, device]);
    const fail = device => db.query("select record_print_failure_v2($1, $2, $3)", [tenant, token, device]);
    assert.deepEqual([await claim("one"), await claim("one"), await claim("two"), await claim(null)], [true, true, false, false]);
    await fail("two");
    assert.deepEqual([(await job()).consecutive_failures, await claim("two")], [0, false]);
    await fail("one");
    assert.deepEqual([(await job()).consecutive_failures, await claim("two")], [1, true]);
    await db.query("update print_jobs set claimed_at = now() - interval '3 minutes' where order_id = $1", [sale]);
    assert.equal(await claim("one"), true);
    assert.equal((await job()).claimed_by, "one");
  }],
  ["a_removed_manager_gets_no_printer_link", async db => {
    const { id: tenant } = await restaurant(db);
    const owner = await login(db, tenant, "owner_id");
    const [manager, cashier] = [await login(db, tenant, "manager"), await login(db, tenant, "cashier")];
    const issue = (who, token) => value(db, "select issue_print_token_v1($1, $2, $3) as value", [tenant, who, token]);
    const current = () => value(db, "select print_token as value from restaurants where id = $1", [tenant]);
    const link = letter => letter.repeat(20) + tenant;
    assert.equal(await issue(manager, link("a")), true);
    assert.equal(await issue(cashier, link("b")), false);
    assert.equal(await issue(owner, "short"), false);
    const member = await value(db, "select id as value from staff where user_id = $1", [manager]);
    const gone = await value(db, "select remove_staff_login_v1($1, $2, $3) as value", [tenant, owner, member]);
    assert.equal(gone.outcome, "removed");
    assert.equal(await issue(manager, link("c")), false);
    assert.equal(await current(), link("a"));
    assert.equal(await issue(owner, link("d")), true);
    assert.equal(await current(), link("d"));
  }],
];
