import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { actor, order, restaurant, row, value } from "./fixtures.mjs";

const fiscal = ["XAXX010101000", "Contract Customer", "06600", "616", "S01", null, "es"];
const ZONE = "America/Mexico_City";
// The last day of the previous local month: a sale paid then has closed online.
const lastMonth = `(date_trunc('month', now() at time zone '${ZONE}') - interval '1 day') at time zone '${ZONE}'`;
const noReference = [null, null, null, null];

function submit(db, tenant, source, orders, { reference = noReference, staff = null } = {}) {
  return value(db, `select cfdi_submit_v1($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16) as value`,
    [tenant, source, orders, ...reference, ...fiscal, "customer", staff]);
}

// A paid order with its money in the ledger at `paidAt` (now by default).
async function settled(db, tenant, { paidAt = null, total = 100 } = {}) {
  const id = await order(db, tenant, { status: "completed", paid: true, total });
  await pay(db, tenant, id, paidAt);
  return id;
}

function pay(db, tenant, id, paidAt = null, amount = 100) {
  return db.query(`insert into payments (restaurant_id, order_id, amount, method, actor_email, created_at)
    values ($1, $2, $3, 'cash', $4, coalesce(${paidAt ?? "null"}, clock_timestamp()))`, [tenant, id, amount, actor]);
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
  return value(db, "select cfdi_transition_v1($1, $2, $3, $4, $5, $6) as value", [request, tenant, user, to, reason, uuid]);
}

function match(db, request, tenant, user, orders) {
  return value(db, "select cfdi_match_v1($1, $2, $3, $4) as value", [request, tenant, user, orders]);
}

// A file row as the finalizer writes it: its own upload key, and for an XML
// the folio fiscal its timbre carries. `legacy` writes a row from before
// uploads were validated (no upload id, the bare derived key).
async function attach(db, request, tenant, kind, { stamp = null, key = null, legacy = false } = {}) {
  const upload = legacy ? null : randomUUID();
  const objectKey = key ?? `${tenant}/${request}/${kind}${upload ? `/${upload}` : ""}`;
  await db.query(`insert into cfdi_files (request_id, restaurant_id, kind, object_key, bytes, sha256, upload_id, stamp_uuid)
    values ($1, $2, $3, $4, 1024, repeat('a', 64), $5, $6)`,
  [request, tenant, kind, objectKey, upload, kind === "xml" && !legacy ? stamp ?? randomUUID() : null]);
  return objectKey;
}

// Both documents of an issued factura whose timbre names `stamp`.
async function attachBoth(db, request, tenant, stamp) {
  return [await attach(db, request, tenant, "pdf"), await attach(db, request, tenant, "xml", { stamp })];
}

function recordFile(db, request, tenant, user, kind, upload, { stored, bytes = 2048, sha = "b".repeat(64), stamp } = {}) {
  const stampUuid = stamp === undefined ? (kind === "xml" ? randomUUID() : null) : stamp;
  return value(db, "select cfdi_record_file_v1($1, $2, $3, $4, $5, $6, $7, $8, $9) as value",
    [request, tenant, user, kind, upload, bytes, sha, stampUuid, stored]);
}

const stash = (db, key) => db.query("insert into storage.objects (bucket_id, name) values ('cfdi-files', $1)", [key]);
const queued = async (db, request) => (await db.query(
  "select object_key from cfdi_purge_queue where request_id = $1 and deleted_at is null order by object_key", [request],
)).rows.map(r => r.object_key);

const review = (db, id) => value(db, "select needs_review as value from cfdi_requests where id = $1", [id]);

async function today(db) {
  return value(db, `select (now() at time zone '${ZONE}')::date::text as value`);
}

export const cases = [
  ["invoice request submit", async db => {
    const { id: tenant } = await restaurant(db);
    const { id: other } = await restaurant(db);
    const manager = await login(db, tenant, "manager");
    const waiter = await login(db, tenant, "waiter");
    const sale = await settled(db, tenant);
    const open = await order(db, tenant, { status: "received" });
    const returned = await order(db, tenant, { status: "completed", paid: true, total: 0 });
    const foreign = await settled(db, other);

    assert.deepEqual(await submit(db, tenant, "ticket", [open]), { status: "not_settled" });
    assert.deepEqual(await submit(db, tenant, "ticket", [returned]), { status: "not_settled" });
    assert.deepEqual(await submit(db, tenant, "ticket", [foreign]), { status: "not_found" });
    assert.deepEqual(await submit(db, tenant, "ticket", []), { status: "invalid" });
    assert.deepEqual(await submit(db, tenant, "manual", [sale]), { status: "invalid" });
    assert.deepEqual(await submit(db, tenant, "ticket", [sale], { staff: manager }), { status: "invalid" });

    const created = await submit(db, tenant, "ticket", [sale]);
    assert.equal(created.status, "created");
    assert.equal(created.needs_review, false);
    assert.deepEqual(await row(db, `select r.status, p.rfc, c.order_id, e.action, e.actor
      from cfdi_requests r join cfdi_request_private p on p.request_id = r.id
      join cfdi_claims c on c.request_id = r.id join cfdi_events e on e.request_id = r.id where r.id = $1`,
    [created.id]), { status: "new", rfc: "XAXX010101000", order_id: sale, action: "submitted", actor: "customer" });

    // The same sale again, from any source, reserves nothing.
    assert.deepEqual(await submit(db, tenant, "ticket", [sale]), { status: "claimed" });
    assert.deepEqual(await submit(db, tenant, "assisted", [sale], { staff: manager }), { status: "claimed" });
    assert.equal(await value(db, "select count(*)::int as value from cfdi_requests where restaurant_id = $1", [tenant]), 1);

    // Assisted skips the cutoff, so only a manager may send it.
    const old = await settled(db, tenant, { paidAt: lastMonth });
    assert.deepEqual(await submit(db, tenant, "assisted", [old], { staff: waiter }), { status: "forbidden" });
    assert.deepEqual(await submit(db, tenant, "assisted", [old]), { status: "forbidden" });
    assert.deepEqual(await submit(db, tenant, "ticket", [old]), { status: "closed" });
    const assisted = await submit(db, tenant, "assisted", [old], { staff: manager });
    assert.equal(assisted.status, "created");
    assert.equal(await value(db, "select actor as value from cfdi_events where request_id = $1", [assisted.id]), manager);

    // The ledger dates the sale; when it cannot, staff review instead of a guess.
    const unpaidLedger = await order(db, tenant, { status: "completed", paid: true });
    const undated = await submit(db, tenant, "ticket", [unpaidLedger]);
    assert.deepEqual([undated.status, undated.needs_review], ["created", true]);
    const installments = await order(db, tenant, { status: "completed", paid: true });
    await pay(db, tenant, installments, lastMonth, 50);
    await pay(db, tenant, installments, null, 50);
    const split = await submit(db, tenant, "ticket", [installments]);
    assert.deepEqual([split.status, split.needs_review], ["created", true]);

    // Typed by hand: the whole reference, and the typed date's month.
    const reference = ["A-1", await today(db), 100, "MXN"];
    assert.equal((await submit(db, tenant, "manual", null, { reference })).status, "created");
    assert.deepEqual(await submit(db, tenant, "manual", null, { reference: ["A-1", reference[1], null, "MXN"] }),
      { status: "invalid" });
    const lastMonthDay = await value(db, `select (${lastMonth} at time zone '${ZONE}')::date::text as value`);
    assert.deepEqual(await submit(db, tenant, "manual", null, { reference: ["A-2", lastMonthDay, 100, "MXN"] }),
      { status: "closed" });
  }],
  ["invoice request match", async db => {
    const { id: tenant } = await restaurant(db);
    const owner = await login(db, tenant, "owner_id");
    const waiter = await login(db, tenant, "waiter");
    const typed = await submit(db, tenant, "manual", null, { reference: ["B-7", await today(db), 100, "MXN"] });
    assert.equal(typed.status, "created");
    assert.equal(await transition(db, typed.id, tenant, owner, "in_progress"), "ok");
    const stamp = randomUUID();
    await attachBoth(db, typed.id, tenant, stamp);
    // A typed request is never issued before staff tie it to a sale.
    assert.equal(await transition(db, typed.id, tenant, owner, "issued", null, stamp), "unmatched");

    const held = await settled(db, tenant);
    assert.equal((await submit(db, tenant, "ticket", [held])).status, "created");
    const old = await settled(db, tenant, { paidAt: lastMonth });
    const sale = await settled(db, tenant);
    assert.equal(await match(db, typed.id, tenant, waiter, [sale]), "forbidden");
    assert.equal(await match(db, typed.id, tenant, owner, []), "invalid");
    assert.equal(await match(db, typed.id, tenant, owner, [held]), "claimed");
    assert.equal(await match(db, typed.id, tenant, owner, [old]), "closed");
    assert.equal(await match(db, typed.id, tenant, owner, [sale]), "ok");
    assert.equal(await match(db, typed.id, tenant, owner, [sale]), "illegal");
    assert.deepEqual(await submit(db, tenant, "ticket", [sale]), { status: "claimed" });
    assert.equal(await transition(db, typed.id, tenant, owner, "issued", null, stamp), "ok");
  }],
  ["invoice request transition", async db => {
    const { id: tenant } = await restaurant(db);
    const owner = await login(db, tenant, "owner_id");
    const manager = await login(db, tenant, "manager");
    const waiter = await login(db, tenant, "waiter");
    const sale = await settled(db, tenant);
    const { id } = await submit(db, tenant, "ticket", [sale]);
    const state = () => row(db, `select r.status, r.resolved_at is not null as resolved, p.purge_after is not null as purging,
      (select count(*)::int from cfdi_claims c where c.request_id = r.id) as claims
      from cfdi_requests r join cfdi_request_private p on p.request_id = r.id where r.id = $1`, [id]);

    assert.equal(await transition(db, id, tenant, waiter, "in_progress"), "forbidden");
    assert.equal(await transition(db, id, randomUUID(), owner, "in_progress"), "not_found");
    assert.equal(await transition(db, id, tenant, owner, "issued", null, randomUUID()), "illegal");
    assert.equal(await transition(db, id, tenant, manager, "in_progress"), "ok");
    assert.equal(await transition(db, id, tenant, owner, "in_progress"), "illegal");

    const uuid = randomUUID();
    assert.equal(await transition(db, id, tenant, owner, "issued", null, uuid), "files_missing");
    await attach(db, id, tenant, "pdf");
    assert.equal(await transition(db, id, tenant, owner, "issued", null, uuid), "files_missing");
    // A storage key is derived from the row, never chosen.
    await db.query("savepoint key");
    await assert.rejects(attach(db, id, tenant, "xml", { stamp: uuid, key: `${tenant}/${randomUUID()}/xml/${randomUUID()}` }),
      { code: "23514" });
    await db.query("rollback to savepoint key");
    assert.deepEqual(await state(), { status: "in_progress", resolved: false, purging: false, claims: 1 });

    // Rejection frees the sale for a new request and starts the purge clock.
    assert.equal(await transition(db, id, tenant, owner, "rejected", ""), "invalid");
    assert.equal(await transition(db, id, tenant, owner, "rejected", "The RFC does not match the tax certificate"), "ok");
    assert.deepEqual(await state(), { status: "rejected", resolved: true, purging: true, claims: 0 });
    assert.equal(await transition(db, id, tenant, owner, "in_progress"), "illegal");
    const again = await submit(db, tenant, "ticket", [sale]);
    assert.equal(again.status, "created");

    // Issued with both files, once per folio fiscal.
    assert.equal(await transition(db, again.id, tenant, owner, "in_progress"), "ok");
    const againKeys = await attachBoth(db, again.id, tenant, uuid);
    assert.equal(await transition(db, again.id, tenant, owner, "issued", null, "not-a-uuid"), "invalid");
    assert.equal(await transition(db, again.id, tenant, owner, "issued", null, uuid), "ok");
    assert.deepEqual(await row(db, "select status, cfdi_uuid from cfdi_requests where id = $1", [again.id]),
      { status: "issued", cfdi_uuid: uuid.toUpperCase() });
    assert.deepEqual(await submit(db, tenant, "ticket", [sale]), { status: "claimed" });

    const second = await submit(db, tenant, "ticket", [await settled(db, tenant)]);
    assert.equal(await transition(db, second.id, tenant, owner, "in_progress"), "ok");
    await attachBoth(db, second.id, tenant, uuid);
    assert.equal(await transition(db, second.id, tenant, owner, "issued", null, uuid), "uuid_taken");

    // A sale cancelled after the request is not issued; the request goes to review.
    const changing = await settled(db, tenant);
    const third = await submit(db, tenant, "ticket", [changing]);
    assert.equal(await transition(db, third.id, tenant, owner, "in_progress"), "ok");
    const thirdStamp = randomUUID();
    await attachBoth(db, third.id, tenant, thirdStamp);
    await db.query("update orders set status = 'cancelled' where id = $1", [changing]);
    assert.equal(await transition(db, third.id, tenant, owner, "issued", null, thirdStamp), "sale_changed");
    assert.equal(await review(db, third.id), true);

    // The purge takes only what is due, queues its documents, and keeps the record.
    await db.query("update cfdi_request_private set purge_after = now() - interval '1 second' where request_id = $1", [again.id]);
    assert.equal(await value(db, "select cfdi_purge_v1() as value"), 1);
    assert.equal(await value(db, "select count(*)::int as value from cfdi_request_private where request_id = any($1)",
      [[id, again.id]]), 1);
    // The legacy derived keys and both registered upload keys.
    assert.deepEqual(await queued(db, again.id),
      [`${tenant}/${again.id}/pdf`, `${tenant}/${again.id}/xml`, ...againKeys].sort());
    assert.deepEqual(await row(db, `select r.status,
        (select count(*)::int from cfdi_claims c where c.request_id = r.id) as claims,
        (select count(*)::int from cfdi_files f where f.request_id = r.id and f.purged_at is not null) as purged_files,
        (select count(*)::int from cfdi_events e where e.request_id = r.id and e.action = 'purged') as purged_events
      from cfdi_requests r where r.id = $1`, [again.id]),
    { status: "issued", claims: 1, purged_files: 2, purged_events: 1 });
  }],
  ["invoice file finalizer", async db => {
    const { id: tenant } = await restaurant(db);
    const owner = await login(db, tenant, "owner_id");
    const waiter = await login(db, tenant, "waiter");
    const { id } = await submit(db, tenant, "ticket", [await settled(db, tenant)]);
    const upload = randomUUID();
    const key = `${tenant}/${id}/pdf/${upload}`;
    const reservations = () => value(db, "select count(*)::int as value from cfdi_upload_reservations where request_id = $1", [id]);

    // Malformed calls, the wrong tenant or login, and a request not being worked on reserve nothing.
    assert.equal(await recordFile(db, id, tenant, owner, "pdf", upload, { stored: false, stamp: randomUUID() }), "invalid");
    assert.equal(await recordFile(db, id, tenant, owner, "xml", upload, { stored: false, stamp: null }), "invalid");
    assert.equal(await recordFile(db, id, tenant, owner, "pdf", upload, { stored: false, bytes: 5242881 }), "invalid");
    assert.equal(await recordFile(db, id, tenant, owner, "pdf", upload, { stored: false, sha: "B".repeat(64) }), "invalid");
    assert.equal(await recordFile(db, id, randomUUID(), owner, "pdf", upload, { stored: false }), "not_found");
    assert.equal(await recordFile(db, id, tenant, waiter, "pdf", upload, { stored: false }), "forbidden");
    assert.equal(await recordFile(db, id, tenant, owner, "pdf", upload, { stored: false }), "illegal");
    assert.equal(await reservations(), 0);

    assert.equal(await transition(db, id, tenant, owner, "in_progress"), "ok");
    // Finalizing needs a live reservation and the object in storage.
    assert.equal(await recordFile(db, id, tenant, owner, "pdf", upload, { stored: true }), "illegal");
    assert.equal(await recordFile(db, id, tenant, owner, "pdf", upload, { stored: false }), "ok");
    assert.equal(await reservations(), 1);
    assert.equal(await recordFile(db, id, tenant, owner, "pdf", upload, { stored: true }), "file_conflict");
    await stash(db, key);
    assert.equal(await recordFile(db, id, tenant, owner, "pdf", upload, { stored: true }), "ok");
    assert.deepEqual(await row(db, "select object_key, upload_id, bytes from cfdi_files where request_id = $1 and kind = 'pdf'", [id]),
      { object_key: key, upload_id: upload, bytes: 2048 });
    assert.equal(await reservations(), 0);

    // The same file again needs no upload; a different one is refused, and a
    // refusal after an upload expires its reservation for the purge.
    assert.equal(await recordFile(db, id, tenant, owner, "pdf", randomUUID(), { stored: false }), "stored");
    const other = randomUUID();
    const otherKey = `${tenant}/${id}/pdf/${other}`;
    assert.equal(await recordFile(db, id, tenant, owner, "pdf", other, { stored: false, sha: "c".repeat(64) }), "file_conflict");
    await db.query("insert into cfdi_upload_reservations values ($1, $2, $3, clock_timestamp() + interval '15 minutes')",
      [otherKey, tenant, id]);
    assert.equal(await recordFile(db, id, tenant, owner, "pdf", other, { stored: true, sha: "c".repeat(64) }), "file_conflict");
    assert.equal(await value(db, "select expires_at <= clock_timestamp() as value from cfdi_upload_reservations where object_key = $1",
      [otherKey]), true);

    // An XML carries its timbre's folio fiscal; a legacy unvalidated XML is replaced once and its key queued.
    const legacyKey = await attach(db, id, tenant, "xml", { legacy: true });
    const stamp = randomUUID();
    const xmlUpload = randomUUID();
    assert.equal(await recordFile(db, id, tenant, owner, "xml", xmlUpload, { stored: false, stamp }), "ok");
    await stash(db, `${tenant}/${id}/xml/${xmlUpload}`);
    assert.equal(await recordFile(db, id, tenant, owner, "xml", xmlUpload, { stored: true, stamp }), "ok");
    assert.deepEqual(await row(db, "select upload_id, stamp_uuid from cfdi_files where request_id = $1 and kind = 'xml'", [id]),
      { upload_id: xmlUpload, stamp_uuid: stamp });
    assert.deepEqual(await queued(db, id), [legacyKey]);
    assert.equal(await transition(db, id, tenant, owner, "issued", null, stamp), "ok");

    // An issued request takes no more files.
    assert.equal(await recordFile(db, id, tenant, owner, "pdf", randomUUID(), { stored: false, sha: "d".repeat(64) }), "illegal");
  }],
  ["invoice issue checks the timbre", async db => {
    const { id: tenant } = await restaurant(db);
    const owner = await login(db, tenant, "owner_id");
    const { id } = await submit(db, tenant, "ticket", [await settled(db, tenant)]);
    assert.equal(await transition(db, id, tenant, owner, "in_progress"), "ok");
    // Unvalidated legacy uploads do not count: they must be uploaded again.
    await attach(db, id, tenant, "pdf", { legacy: true });
    await attach(db, id, tenant, "xml", { legacy: true });
    const stamp = randomUUID();
    assert.equal(await transition(db, id, tenant, owner, "issued", null, stamp), "files_missing");
    await db.query("delete from cfdi_files where request_id = $1", [id]);
    await attachBoth(db, id, tenant, stamp);
    assert.equal(await transition(db, id, tenant, owner, "issued", null, randomUUID()), "stamp_mismatch");
    assert.equal(await value(db, "select status as value from cfdi_requests where id = $1", [id]), "in_progress");
    // The folio is compared as a uuid, whatever its case.
    assert.equal(await transition(db, id, tenant, owner, "issued", null, stamp.toLowerCase()), "ok");
  }],
  ["invoice purge clears abandoned uploads", async db => {
    const { id: tenant } = await restaurant(db);
    const { id } = await submit(db, tenant, "ticket", [await settled(db, tenant)]);
    const expired = `${tenant}/${id}/pdf/${randomUUID()}`;
    const live = `${tenant}/${id}/xml/${randomUUID()}`;
    await db.query(`insert into cfdi_upload_reservations values
      ($1, $3, $4, clock_timestamp() - interval '1 second'), ($2, $3, $4, clock_timestamp() + interval '15 minutes')`,
    [expired, live, tenant, id]);
    // A key the worker already deleted, written again in storage afterwards.
    const late = `${tenant}/${id}/pdf/${randomUUID()}`;
    await db.query("insert into cfdi_purge_queue (object_key, restaurant_id, request_id, deleted_at) values ($1, $2, $3, now())",
      [late, tenant, id]);
    await stash(db, late);

    assert.equal(await value(db, "select cfdi_purge_v1() as value"), 0);
    assert.deepEqual(await queued(db, id), [expired, late].sort());
    assert.deepEqual((await db.query("select object_key from cfdi_upload_reservations where request_id = $1", [id]))
      .rows.map(r => r.object_key), [live]);
  }],
];
