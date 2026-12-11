import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { actor, code, refused, restaurant, row, sitting, value } from "./fixtures.mjs";

// Order ahead, PR 1: a pickup has no table, sitting or account, is prepaid
// while live, keeps its fulfilment, and is never collected, counted as
// pay-later or written off. Contacts answer only the people who hand it over.
// PR 2: the intake, the pickup writer under the money lock, confirmation with
// the payment, and expiry taking the pickup and its contact with the order.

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

export async function login(db, tenant, role) {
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
    // On needs live hours (restaurant_pickup_settings_hours_live).
    await openPickup(db, tenant);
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
  ["pickup intake: tier, switch, hours, card payments and pause", async db => {
    const { id: tenant } = await restaurant(db);
    const intake = () => value(db, "select public.pickup_intake_v1($1) as value", [tenant]);
    assert.equal(await intake(), "off");
    // On needs live hours, by the database's own rule.
    await rejectsCheck(db, "on_without_hours", () => db.query(
      "insert into restaurant_pickup_settings (restaurant_id, enabled) values ($1, true)", [tenant]));
    await openPickup(db, tenant, { charges: false });
    assert.equal(await intake(), "off", "no card payments");
    await db.query("update restaurants set stripe_charges_enabled = true where id = $1", [tenant]);
    assert.equal(await intake(), null);
    await db.query("update restaurants set accepting_orders = false where id = $1", [tenant]);
    assert.equal(await intake(), "paused");
    await db.query("update restaurants set accepting_orders = true where id = $1", [tenant]);
    await db.query(`update restaurant_pickup_settings set hours = jsonb_build_object('enabled', true, 'rules',
        jsonb_build_array(jsonb_build_object('allDay', true, 'days', (select jsonb_agg(d) from generate_series(0, 6) d
          where d <> extract(dow from clock_timestamp() at time zone (select timezone from restaurants where id = $1))::int))))
      where restaurant_id = $1`, [tenant]);
    assert.equal(await intake(), "closed");
    await db.query("update restaurants set plan = 'caja' where id = $1", [tenant]);
    assert.equal(await intake(), "off");
  }],
  ["pickup writer: one pending pickup with its contact, paid online, or nothing", async db => {
    const { id: tenant, account } = await restaurant(db);
    await openPickup(db, tenant);
    const { result, id } = await writePickup(db, tenant, account);
    assert.equal(result.orderId, id);
    assert.equal(result.prepMinutes, 20);
    assert.deepEqual(await row(db, `select o.fulfilment, o.status, o.paid, o.table_id, o.session_id, o.customer_name,
        p.status as pickup, p.prep_minutes, p.promised_at > now() + interval '19 minutes' as promised,
        v.customer_name as contact, v.email, v.phone
      from orders o join order_pickups p on p.order_id = o.id join order_pickup_private v on v.order_id = o.id
      where o.id = $1`, [id]), {
      fulfilment: "pickup", status: "pending_payment", paid: false, table_id: null, session_id: null,
      customer_name: "Ana", pickup: "awaiting_payment", prep_minutes: 20, promised: true,
      contact: "Ana", email: "ana@example.invalid", phone: null,
    });

    // A request for another order, or on another account, or with nothing to charge, writes nothing.
    await refused(db, "checkout_provenance_changed", () => writePickup(db, tenant, account, { otherOrder: true }));
    await refused(db, "checkout_provenance_changed", () => writePickup(db, tenant, `acct_${code()}`));
    await refused(db, "pickup_needs_payment", () => writePickup(db, tenant, account, { total: 0 }));

    // A paused restaurant and a full queue are answered, not raised.
    await db.query("update restaurants set accepting_orders = false where id = $1", [tenant]);
    assert.deepEqual((await writePickup(db, tenant, account)).result, { pickupRefused: "paused" });
    await db.query("update restaurants set accepting_orders = true where id = $1", [tenant]);
    for (let i = 0; i < 19; i++) await writePickup(db, tenant, account);
    assert.deepEqual((await writePickup(db, tenant, account)).result, { pickupRefused: "full" });
    assert.equal(await value(db, "select count(*)::int as value from orders where restaurant_id = $1", [tenant]), 20);
  }],
  ["pickup writer: two unpaid pickups per client, and the first writer is retired", async db => {
    const { id: tenant, account } = await restaurant(db);
    await openPickup(db, tenant);
    const client = clientKey();
    const first = await writePickup(db, tenant, account, { client });
    await writePickup(db, tenant, account, { client });
    assert.deepEqual((await writePickup(db, tenant, account, { client })).result, { pickupRefused: "client" });
    // Another client is not held up by this one.
    assert.ok((await writePickup(db, tenant, account)).result.orderId);
    assert.equal(await value(db, "select client_key as value from order_pickups where order_id = $1", [first.id]), client);
    // A pickup no longer awaiting payment frees its slot.
    await db.query("update order_pickups set status = 'cancelled', cancelled_at = now() where order_id = $1", [first.id]);
    assert.ok((await writePickup(db, tenant, account, { client })).result.orderId);
    // A key that is not the limiter's is refused outright, never counted as nobody's.
    await refused(db, "pickup_client_missing", () => writePickup(db, tenant, account, { client: null }));
    await refused(db, "pickup_client_missing", () => writePickup(db, tenant, account, { client: "203.0.113.30" }));
    // create_pickup_order_v1 had no client cap: it reached dev before review and now takes nothing.
    await refused(db, "pickup_writer_retired", () => db.query(
      "select public.create_pickup_order_v1($1, '{}', '{}', null, '[]', false, 0, 'initial', '{}')", [tenant]));
  }],
  ["pickup payment confirms it once; expiry takes the pickup and its contact", async db => {
    const { id: tenant, account } = await restaurant(db);
    await openPickup(db, tenant);
    const { id } = await writePickup(db, tenant, account);
    const session = `cs_${code()}`;
    const intent = `pi_${code()}`;
    await db.query("update diner_checkouts set stripe_session_id = $2, stripe_payment_intent = $3 where id = $1",
      [id, session, intent]);
    await db.query("update order_pickups set promised_at = now() - interval '1 minute' where order_id = $1", [id]);
    for (let i = 0; i < 2; i++) {
      await db.query("select public.settle_single_card_order_v1($1, $2, $3, false)", [id, session, intent]);
    }
    assert.deepEqual(await row(db, `select o.paid, o.status, o.pay_method, p.status as pickup,
        p.confirmed_at is not null as confirmed, p.promised_at >= now() + interval '19 minutes' as promised,
        (select count(*)::int from payments where order_id = o.id) as payments,
        (select sum(amount) from payments where order_id = o.id) = 100 as amount
      from orders o join order_pickups p on p.order_id = o.id where o.id = $1`, [id]), {
      paid: true, status: "received", pay_method: "card", pickup: "confirmed", confirmed: true, promised: true,
      payments: 1, amount: true,
    });

    const { id: unpaid } = await writePickup(db, tenant, account);
    const page = `cs_${code()}`;
    await db.query("update diner_checkouts set stripe_session_id = $2 where id = $1", [unpaid, page]);
    await db.query("select public.abandon_pay_now_order_v1($1, $1, $2)", [unpaid, page]);
    assert.equal(await value(db, `select (select count(*) from orders where id = $1)
      + (select count(*) from order_pickups where order_id = $1)
      + (select count(*) from order_pickup_private where order_id = $1) as value`, [unpaid]), "0");
  }],
];

/** Pickup switched on with all-day hours, on a restaurant that takes cards. */
export async function openPickup(db, tenant, { charges = true } = {}) {
  await db.query("update restaurants set stripe_charges_enabled = $2 where id = $1", [tenant, charges]);
  await db.query(`insert into restaurant_pickup_settings (restaurant_id, enabled, hours) values ($1, true,
    '{"enabled": true, "rules": [{"days": [0, 1, 2, 3, 4, 5, 6], "allDay": true}]}')`, [tenant]);
}

/** The route's call to create_pickup_order_v2, for a MX$100 pickup. */
export async function writePickup(db, tenant, account, {
  otherOrder = false, total = 100, client = clientKey(), items = [], demand = [], inventory = false,
  contact = { name: "Ana", email: "ana@example.invalid", phone: null },
} = {}) {
  const id = randomUUID();
  const revision = await value(db, `select coalesce((select revision::text from order_catalog_revisions
    where restaurant_id = $1), 'initial') as value`, [tenant]);
  const order = { id, subtotal: total, service_fee: 0, tip: 0, tax_pct: 0, discount: 0, total, currency: "MXN", items };
  const metadata = { restaurant_id: tenant, order_id: otherOrder ? randomUUID() : id };
  const attempt = { id, restaurant_id: tenant, stripe_account_id: account, livemode: false, currency: "MXN",
    amount_cents: Math.round(total * 100), metadata, order_ids: [id], idempotency_key: `checkout-${id}`, stripe_params: {} };
  const result = await value(db, `select public.create_pickup_order_v2($1, $2, $3, null, $7::jsonb, $8, 0, $4, $5, $6)
    as value`, [tenant, order, attempt, revision, contact, client,
    JSON.stringify(demand), inventory]);
  return { id, result };
}

/** A client as the pickup limiter keys one: 20 hex characters naming nobody. */
function clientKey() {
  return randomUUID().replaceAll("-", "").slice(0, 20);
}
