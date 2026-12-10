import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { actor, refused, restaurant, sitting, value } from "./fixtures.mjs";

// Order ahead, PR 1: a pickup has no table, sitting or account, is prepaid
// while live, keeps its fulfilment, and is never collected, counted as
// pay-later or written off. Contacts answer only the people who hand it over.

function pickup(db, tenant, { status = "pending_payment", paid = false, table = null, session = null } = {}) {
  return value(db, `insert into orders (restaurant_id, subtotal, total, status, paid, table_id, session_id, fulfilment)
    values ($1, 100, 100, $2, $3, $4, $5, 'pickup') returning id as value`,
  [tenant, status, paid, table, session]);
}

async function rejectsCheck(db, name, write) {
  await db.query(`savepoint ${name}`);
  await assert.rejects(write(), { code: "23514" });
  await db.query(`rollback to savepoint ${name}`);
}

async function login(db, tenant, role) {
  const id = randomUUID();
  await db.query("insert into auth.users(id, email, aud, role) values ($1, $2, 'authenticated', 'authenticated')",
    [id, `contract-${id}@example.invalid`]);
  if (role === "owner_id") await db.query("update restaurants set owner_id = $2 where id = $1", [tenant, id]);
  else await db.query("insert into staff (restaurant_id, user_id, email, role) values ($1, $2, $3, $4)",
    [tenant, id, `contract-${id}@example.invalid`, role]);
  return id;
}

export const cases = [
  ["pickup order shape and prepaid rule", async db => {
    const { id: tenant } = await restaurant(db);
    const { table, session } = await sitting(db, tenant);
    await rejectsCheck(db, "with_table", () => pickup(db, tenant, { table }));
    await rejectsCheck(db, "with_session", () => pickup(db, tenant, { session }));
    // No account either: the same constraint, pinned in account-debt.spec.ts
    // (gate fixtures never write account_id on an order directly).
    await rejectsCheck(db, "with_label", () => db.query(`insert into orders (restaurant_id, total, table_label, fulfilment)
      values ($1, 100, 'Table 1', 'pickup')`, [tenant]));
    // Live and unpaid is pay-later debt: refused. Awaiting payment is fine.
    await rejectsCheck(db, "unpaid_live", () => pickup(db, tenant, { status: "received" }));
    const waiting = await pickup(db, tenant);
    const live = await pickup(db, tenant, { status: "received", paid: true });
    await rejectsCheck(db, "write_off", () => db.query("update orders set written_off = true where id = $1", [live]));
    await refused(db, "order fulfilment cannot change",
      () => db.query("update orders set fulfilment = 'standard' where id = $1", [waiting]));
    // A walk-in and an order whose table was deleted are standard and unchanged.
    const walkIn = await value(db, "insert into orders (restaurant_id, total) values ($1, 100) returning fulfilment as value", [tenant]);
    assert.equal(walkIn, "standard");
    await db.query("insert into orders (restaurant_id, total, table_label) values ($1, 100, 'Deleted table')", [tenant]);
  }],
  ["pickup stays out of the pay-later quota and the till", async db => {
    const { id: tenant } = await restaurant(db);
    for (let i = 0; i < 25; i++) await pickup(db, tenant);
    assert.equal(await value(db, "select public.counter_pay_later_full($1) as value", [tenant]), false);
    // Settlement refuses a pickup even when it is the only order named.
    const waiting = await pickup(db, tenant);
    await refused(db, "not_owed", () => db.query("select public.settle_orders_v2($1, $2, 'cash', $3, null)",
      [tenant, [waiting], actor]));
  }],
  ["pickup availability and contact access", async db => {
    const { id: tenant } = await restaurant(db); // casa
    assert.equal(await value(db, "select public.pickup_available_v1($1) as value", [tenant]), false);
    await db.query("insert into restaurant_pickup_settings (restaurant_id, enabled) values ($1, true)", [tenant]);
    assert.equal(await value(db, "select public.pickup_available_v1($1) as value", [tenant]), true);
    await db.query("update restaurants set plan = 'caja' where id = $1", [tenant]);
    assert.equal(await value(db, "select public.pickup_available_v1($1) as value", [tenant]), false);
    await db.query("update restaurants set plan = 'casa' where id = $1", [tenant]);

    const { id: other } = await restaurant(db);
    const order = await pickup(db, tenant);
    await db.query(`insert into order_pickups (order_id, restaurant_id, prep_minutes, promised_at)
      values ($1, $2, 20, now() + interval '20 minutes')`, [order, tenant]);
    await db.query(`insert into order_pickup_private (order_id, restaurant_id, customer_name, email)
      values ($1, $2, 'Ana', 'ana@example.invalid')`, [order, tenant]);
    const contact = (user, place = tenant) => value(db, "select public.pickup_contact_v1($1, $2, $3) as value", [place, user, order]);
    assert.equal((await contact(await login(db, tenant, "cashier"))).name, "Ana");
    assert.equal((await contact(await login(db, tenant, "owner_id"))).email, "ana@example.invalid");
    assert.equal(await contact(await login(db, tenant, "kitchen")), null);
    assert.equal(await contact(await login(db, tenant, "waiter")), null);
    assert.equal(await contact(await login(db, other, "manager"), other), null);
    // A pickup row cannot point at a standard order.
    const standard = await value(db, "insert into orders (restaurant_id, total) values ($1, 100) returning id as value", [tenant]);
    await db.query("savepoint standard_row");
    await assert.rejects(db.query(`insert into order_pickups (order_id, restaurant_id, prep_minutes, promised_at)
      values ($1, $2, 20, now())`, [standard, tenant]), { code: "23503" });
    await db.query("rollback to savepoint standard_row");
  }],
];
