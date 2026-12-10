import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { actor, code, order, restaurant, row, value } from "./fixtures.mjs";

// Loyalty QR credential (2026-12-09): the printed code is a bearer credential.
// Lookups use a keyed digest, writers take the card id, retained copies drop it.

// The app's key, read the way Next reads it. A missing key is a failure, not a
// skip: a case that cannot compare the two keys must not print ok.
function appKey() {
  const file = fileURLToPath(new URL("../../.env.local", import.meta.url));
  const line = existsSync(file) && readFileSync(file, "utf8").split("\n").find(l => l.startsWith("LOYALTY_CREDENTIAL_KEY="));
  const key = process.env.LOYALTY_CREDENTIAL_KEY ?? (line ? line.slice(line.indexOf("=") + 1).trim() : "");
  assert.ok(key.length >= 32, "LOYALTY_CREDENTIAL_KEY is not set in .env.local");
  return key;
}
const appDigest = card => createHmac("sha256", appKey()).update(`loyalty-code|${card}`).digest("hex");

async function program(db, tenant) {
  await db.query(`insert into loyalty_programs (restaurant_id, active, goal, reward)
    values ($1, true, 2, 'Contract coffee')`, [tenant]);
}
const card = (db, tenant, key = code()) => value(db,
  "insert into loyalty_cards (restaurant_id, code, goal) values ($1, $2, 2) returning id as value", [tenant, key]);
const byDigest = (db, digest) => db.query("select id, code from loyalty_cards where credential_digest = $1", [digest]);
const progress = (db, id) => value(db, "select loyalty_progress($1) as value", [id]);

export const loyaltyCredentialCases = [
  ["loyalty_credential_digest", async db => {
    const { id: tenant } = await restaurant(db);
    const key = code();
    const id = await card(db, tenant, key);
    // The database and the app key the same digest, so a route finds the card.
    assert.deepEqual((await byDigest(db, appDigest(key))).rows, [{ id, code: key }]);
    const next = code();
    await db.query("update loyalty_cards set code = $2 where id = $1", [id, next]);
    assert.equal((await byDigest(db, appDigest(key))).rowCount, 0);
    assert.equal((await byDigest(db, appDigest(next))).rows[0].id, id);
    await db.query("savepoint shape");
    await assert.rejects(card(db, tenant, "abc"), { code: "23514" });
    await db.query("rollback to savepoint shape");
  }],
  ["loyalty_issue_and_reissue_card", async db => {
    const { id: tenant } = await restaurant(db);
    const { id: other } = await restaurant(db);
    const issued = await value(db, "select loyalty_issue_card($1, 2, null, 'owner-hash') as value", [tenant]);
    assert.match(issued.code, /^[0-9A-F]{32}$/);
    assert.deepEqual(await row(db, "select restaurant_id, owner_secret_hash, credential_digest from loyalty_cards where id = $1",
      [issued.id]), { restaurant_id: tenant, owner_secret_hash: "owner-hash", credential_digest: appDigest(issued.code) });
    assert.equal(await value(db, "select loyalty_reissue_card($1, $2) as value", [issued.id, other]), null);
    const reissued = await value(db, "select loyalty_reissue_card($1, $2) as value", [issued.id, tenant]);
    assert.match(reissued, /^[0-9A-F]{32}$/);
    assert.notEqual(reissued, issued.code);
    assert.equal((await byDigest(db, appDigest(issued.code))).rowCount, 0);
    assert.equal((await byDigest(db, appDigest(reissued))).rows[0].id, issued.id);
  }],
  ["loyalty_stamp_adjust_redeem_by_card", async db => {
    const { id: tenant } = await restaurant(db);
    await program(db, tenant);
    const id = await card(db, tenant);
    const stamped = await row(db, "select * from loyalty_stamp_by_card($1, $2, $3, null)", [tenant, id, actor]);
    assert.deepEqual(stamped, { card_id: id, progress: 1, goal: 2, stamped: true, refusal: null });
    const adjusted = await row(db, "select * from loyalty_adjust_by_card($1, $2, $3, 1, 'Contract adjustment')", [tenant, id, actor]);
    assert.deepEqual(adjusted, { card_id: id, progress: 2, goal: 2, refusal: null });
    const request = randomUUID();
    const redeem = () => value(db, "select loyalty_redeem_once_by_card($1, $2, $3, 2, 0, $4) as value", [tenant, id, actor, request]);
    const first = await redeem();
    assert.equal(first.reward, "Contract coffee");
    assert.equal(first.round_no, 1);
    assert.equal(await progress(db, id), 0);
    assert.deepEqual(await redeem(), first, "a replayed tap answers the first result");
    assert.equal(await value(db, "select count(*)::int as value from loyalty_redemptions where card_id = $1", [id]), 1);
  }],
  ["loyalty_by_card_refuses_another_restaurant", async db => {
    const { id: tenant } = await restaurant(db);
    const { id: other } = await restaurant(db);
    await program(db, tenant);
    await program(db, other);
    const foreign = await card(db, other);
    const sale = await order(db, tenant);
    const rows = sql => db.query(sql, [tenant, foreign, actor]).then(r => r.rowCount);
    assert.equal(await rows("select * from loyalty_stamp_by_card($1, $2, $3, null)"), 0);
    assert.equal(await rows("select * from loyalty_adjust_by_card($1, $2, $3, 1, 'Contract adjustment')"), 0);
    assert.deepEqual(await value(db, "select loyalty_redeem_once_by_card($1, $2, $3, 2, 0, $4) as value",
      [tenant, foreign, actor, randomUUID()]), { error: "notHere" });
    assert.equal((await value(db, "select attach_loyalty_card_by_card($1, $2, $3, null, $4, true, null) as value",
      [tenant, foreign, sale, actor])).outcome, "unknown");
    assert.equal(await value(db, "select set_card_email_by_card($1, $2, 'x@example.invalid', $3, 'v1', null, null) as value",
      [tenant, foreign, actor]), "unknown");
    assert.equal(await value(db, "select loyalty_delete_card_by_card($1, $2, $3) as value", [tenant, foreign, actor]), false);
    assert.equal(await value(db, "select loyalty_owner_write_by_card($1, 'wrong-hash', true) as value", [foreign]), false);
    assert.equal(await progress(db, foreign), 0);
    assert.equal(await value(db, "select count(*)::int as value from loyalty_cards where id = $1", [foreign]), 1);
    assert.equal(await value(db, "select loyalty_card_id as value from orders where id = $1", [sale]), null);
  }],
  ["loyalty_credential_redaction", async db => {
    const { id: tenant } = await restaurant(db);
    const key = code();
    const id = await card(db, tenant, key);
    // A legacy till still sends the code: stored as the card id, replay agrees.
    const ref = randomUUID();
    const body = { posRef: ref, restaurantId: tenant, method: "cash", loyaltyCode: key.toLowerCase(),
      offline: { subtotal: 80, serviceFee: 0, discount: 0, tip: 20, total: 100 } };
    const queue = payload => value(db, "select queue_offline_sale($1, $2, $3, $4, 'MXN', $4, 'Contract fixture') as value",
      [tenant, ref, payload, actor]);
    const queued = await queue(body);
    assert.equal(queued.queued, true);
    assert.equal(JSON.stringify(queued).includes(key), false);
    const stored = await value(db, "select body as value from offline_sale_queue where pos_ref = $1", [ref]);
    assert.equal(stored.loyaltyCardId, id);
    assert.equal("loyaltyCode" in stored, false);
    assert.equal((await queue(body)).queued, true, "replay with the code is the same receipt");
    // Accounting copies lose loyalty fields and code fragments, not id labels.
    const retain = (source, data) => value(db, `insert into restaurant_accounting_records (restaurant_id, source_table, source_id, row_data)
      values ($1, $2, $3, $4) returning row_data as value`, [tenant, source, randomUUID(), data]);
    const copy = await retain("offline_sale_queue", { body: { ...body, loyaltyAttachment: "a", loyaltyCardId: id } });
    assert.deepEqual(Object.keys(copy.body).filter(k => k.startsWith("loyalty")), []);
    const log = await retain("user_logs", { entity: "loyalty", detail: `card=${key.slice(0, 4)} deleted` });
    assert.equal(log.detail, "redacted=true deleted");
    const label = await retain("user_logs", { entity: "loyalty", detail: "card=1A2B3C4D" });
    assert.equal(label.detail, "card=1A2B3C4D");
    assert.equal(await value(db, "select loyalty_delete_card_by_card($1, $2, $3) as value", [tenant, id, actor]), true);
    const line = await value(db, "select detail as value from user_logs where restaurant_id = $1 and action = 'deleted'", [tenant]);
    assert.equal(line, `card=${id.replaceAll("-", "").slice(0, 8).toUpperCase()}`);
  }],
];
