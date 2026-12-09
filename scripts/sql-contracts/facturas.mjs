import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { actor, order, restaurant, row, value } from "./fixtures.mjs";

const fiscal = ["XAXX010101000", "Contract Customer", "06600", "616", "S01", null, "es"];

function submit(db, tenant, source, orders, reference = [null, null, null, null], who = "customer") {
  return value(db, `select factura_submit_v1($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15) as value`,
    [tenant, source, orders, ...reference, ...fiscal, who]);
}

function settled(db, tenant, created = null) {
  return order(db, tenant, { status: "completed", paid: true, created });
}

// A sale settled in the previous local month: its online window has closed.
const lastMonth = "date_trunc('month', now() at time zone 'America/Mexico_City') - interval '1 day'";

async function lastMonthSale(db, tenant) {
  const created = await value(db, `select (${lastMonth}) at time zone 'America/Mexico_City' as value`);
  return settled(db, tenant, created);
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

function transition(db, request, tenant, user, to, reason = null, uuid = null) {
  return value(db, "select factura_transition_v1($1, $2, $3, $4, $5, $6) as value", [request, tenant, user, to, reason, uuid]);
}

function attach(db, request, tenant, kind) {
  return db.query(`insert into factura_files (request_id, restaurant_id, kind, object_key, bytes, sha256)
    values ($1, $2, $3, $4, 1024, repeat('a', 64))`, [request, tenant, kind, `${tenant}/${request}/${randomUUID()}`]);
}

export const cases = [
  ["factura_submit_v1", async db => {
    const { id: tenant } = await restaurant(db);
    const { id: other } = await restaurant(db);
    const sale = await settled(db, tenant);
    const open = await order(db, tenant, { status: "received" });
    const foreign = await settled(db, other);

    assert.deepEqual(await submit(db, tenant, "ticket", [open]), { status: "not_settled" });
    assert.deepEqual(await submit(db, tenant, "ticket", [foreign]), { status: "not_found" });
    assert.deepEqual(await submit(db, tenant, "ticket", []), { status: "invalid" });
    assert.deepEqual(await submit(db, tenant, "manual", [sale]), { status: "invalid" });

    const created = await submit(db, tenant, "ticket", [sale]);
    assert.equal(created.status, "created");
    // Its starting status is checked by the transition case (only en_proceso or a rejection may follow).
    assert.deepEqual(await row(db, `select p.rfc, c.order_id, e.action, e.actor
      from factura_requests r join factura_request_private p on p.request_id = r.id
      join factura_claims c on c.request_id = r.id join factura_events e on e.request_id = r.id where r.id = $1`,
    [created.id]), { rfc: "XAXX010101000", order_id: sale, action: "submitted", actor: "customer" });
    // The same sale again, from any source, reserves nothing.
    assert.deepEqual(await submit(db, tenant, "ticket", [sale]), { status: "claimed" });
    assert.deepEqual(await submit(db, tenant, "assisted", [sale], undefined, actor), { status: "claimed" });
    assert.equal(await value(db, "select count(*)::int as value from factura_requests where restaurant_id = $1", [tenant]), 1);

    // A sale settled last month: closed online, still recordable by staff.
    const old = await lastMonthSale(db, tenant);
    assert.deepEqual(await submit(db, tenant, "ticket", [old]), { status: "closed" });
    assert.equal((await submit(db, tenant, "assisted", [old], undefined, actor)).status, "created");
    // The ledger's payment time decides the month, not when the order was opened.
    const paidLate = await settled(db, tenant);
    await db.query(`insert into payments (restaurant_id, order_id, amount, method, actor_email, created_at)
      values ($1, $2, 100, 'cash', $3, (${lastMonth}) at time zone 'America/Mexico_City')`, [tenant, paidLate, actor]);
    assert.deepEqual(await submit(db, tenant, "ticket", [paidLate]), { status: "closed" });

    // Typed by hand: the whole reference, and the typed date's month.
    const today = await value(db, "select (now() at time zone 'America/Mexico_City')::date::text as value");
    assert.equal((await submit(db, tenant, "manual", null, ["A-1", today, 100, "MXN"])).status, "created");
    assert.deepEqual(await submit(db, tenant, "manual", null, ["A-1", today, null, "MXN"]), { status: "invalid" });
    const lastMonthDay = await value(db, `select (${lastMonth})::date::text as value`);
    assert.deepEqual(await submit(db, tenant, "manual", null, ["A-2", lastMonthDay, 100, "MXN"]), { status: "closed" });
  }],
  ["factura_transition_v1", async db => {
    const { id: tenant } = await restaurant(db);
    const owner = await login(db, tenant, "owner_id");
    const manager = await login(db, tenant, "manager");
    const waiter = await login(db, tenant, "waiter");
    const sale = await settled(db, tenant);
    const { id } = await submit(db, tenant, "ticket", [sale]);
    const state = () => row(db, `select r.status, r.resolved_at is not null as resolved, p.purge_after is not null as purging,
      (select count(*)::int from factura_claims c where c.request_id = r.id) as claims
      from factura_requests r join factura_request_private p on p.request_id = r.id where r.id = $1`, [id]);

    assert.equal(await transition(db, id, tenant, waiter, "en_proceso"), "forbidden");
    assert.equal(await transition(db, id, randomUUID(), owner, "en_proceso"), "not_found");
    assert.equal(await transition(db, id, tenant, owner, "emitida", null, randomUUID()), "illegal");
    assert.equal(await transition(db, id, tenant, manager, "en_proceso"), "ok");
    assert.equal(await transition(db, id, tenant, owner, "en_proceso"), "illegal");

    const uuid = randomUUID();
    assert.equal(await transition(db, id, tenant, owner, "emitida", null, uuid), "files_missing");
    await attach(db, id, tenant, "pdf");
    assert.equal(await transition(db, id, tenant, owner, "emitida", null, uuid), "files_missing");
    assert.deepEqual(await state(), { status: "en_proceso", resolved: false, purging: false, claims: 1 });

    // Rejection frees the sale for a new request and starts the purge clock.
    assert.equal(await transition(db, id, tenant, owner, "rechazada", ""), "invalid");
    assert.equal(await transition(db, id, tenant, owner, "rechazada", "The RFC does not match the tax certificate"), "ok");
    assert.deepEqual(await state(), { status: "rechazada", resolved: true, purging: true, claims: 0 });
    assert.equal(await transition(db, id, tenant, owner, "en_proceso"), "illegal");
    const again = await submit(db, tenant, "ticket", [sale]);
    assert.equal(again.status, "created");

    // Issued with both files.
    assert.equal(await transition(db, again.id, tenant, owner, "en_proceso"), "ok");
    await attach(db, again.id, tenant, "pdf");
    await attach(db, again.id, tenant, "xml");
    assert.equal(await transition(db, again.id, tenant, owner, "emitida", null, "not-a-uuid"), "invalid");
    assert.equal(await transition(db, again.id, tenant, owner, "emitida", null, uuid), "ok");
    assert.deepEqual(await row(db, "select status, cfdi_uuid from factura_requests where id = $1", [again.id]),
      { status: "emitida", cfdi_uuid: uuid.toUpperCase() });
    assert.deepEqual(await submit(db, tenant, "ticket", [sale]), { status: "claimed" });

    // The purge takes only what is due.
    await db.query("update factura_request_private set purge_after = now() - interval '1 second' where request_id = $1", [id]);
    assert.equal(await value(db, "select factura_purge_v1() as value"), 1);
    assert.equal(await value(db, "select count(*)::int as value from factura_request_private where request_id = any($1)",
      [[id, again.id]]), 1);
  }],
];
