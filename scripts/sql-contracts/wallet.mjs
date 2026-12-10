import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { code, restaurant, value } from "./fixtures.mjs";

// Wallet passes (2026-12-10): a pass belongs to its card's restaurant, Apple's
// registration answers only to the pass's token hash, every card change marks
// the pass pending, and the pass goes with the card.
const hash = text => createHash("sha256").update(text).digest("hex");
const card = (db, tenant) => value(db,
  "insert into loyalty_cards (restaurant_id, code, goal) values ($1, $2, 2) returning id as value", [tenant, code()]);
const digestOf = (db, id) => value(db, "select credential_digest as value from loyalty_cards where id = $1", [id]);
const issue = async (db, tenant, id, token = hash("token"), google = false, digest = null) =>
  value(db, "select wallet_pass_issue_v1($1, $2, $3, $4, $5, 'es') as value",
    [tenant, id, digest ?? await digestOf(db, id), token, google]);
const register = (db, id, token, device, push = "a1b2c3d4e5f60718") =>
  value(db, "select wallet_register_device_v1($1, $2, $3, $4) as value", [id, token, device, push]);
const pending = async (db, id) =>
  (await db.query("select pushed_at is null as pending, changed_at from wallet_passes where card_id = $1", [id])).rows[0];

export const walletCases = [
  ["wallet_pass_issue_scoped_to_restaurant", async db => {
    const { id: tenant } = await restaurant(db);
    const { id: other } = await restaurant(db);
    const id = await card(db, tenant);
    assert.equal(await issue(db, other, id), null);
    assert.equal(await issue(db, tenant, id, hash("token"), false, "0".repeat(64)), null, "a stale code makes no pass");
    assert.equal((await db.query("select 1 from wallet_passes where card_id = $1", [id])).rowCount, 0);
    assert.equal(await issue(db, tenant, id), 0);
    // Adding Google later keeps the Apple token; a null token never clears it.
    assert.equal(await issue(db, tenant, id, null, true), 0);
    const row = (await db.query("select restaurant_id, apple_token_hash, google_object from wallet_passes where card_id = $1",
      [id])).rows[0];
    assert.deepEqual(row, { restaurant_id: tenant, apple_token_hash: hash("token"), google_object: true });
  }],
  ["wallet_registration_needs_the_token", async db => {
    const { id: tenant } = await restaurant(db);
    const id = await card(db, tenant);
    await issue(db, tenant, id);
    assert.equal(await register(db, id, hash("wrong"), "device-1"), "unauthorized");
    assert.equal(await register(db, id, hash("token"), "device-1"), "created");
    assert.equal(await register(db, id, hash("token"), "device-1", "ffffffffffffffff"), "exists");
    for (let i = 2; i <= 10; i++) assert.equal(await register(db, id, hash("token"), `device-${i}`), "created");
    assert.equal(await register(db, id, hash("token"), "device-11"), "full");
    const serials = await db.query("select card_id from wallet_updated_serials_v1('device-1', null)");
    assert.deepEqual(serials.rows, [{ card_id: id }]);
    assert.equal(await value(db, "select wallet_unregister_device_v1($1, $2, 'device-1') as value", [id, hash("wrong")]), false);
    assert.equal(await value(db, "select wallet_unregister_device_v1($1, $2, 'device-1') as value", [id, hash("token")]), true);
    assert.equal((await db.query("select card_id from wallet_updated_serials_v1('device-1', null)")).rowCount, 0);
  }],
  ["wallet_pass_pending_after_card_changes", async db => {
    const { id: tenant } = await restaurant(db);
    const id = await card(db, tenant);
    await issue(db, tenant, id);
    assert.equal((await pending(db, id)).pending, false);
    await db.query(`insert into loyalty_visits (card_id, restaurant_id, visit_day, actor_email)
      values ($1, $2, current_date, 'sql-contract')`, [id, tenant]);
    const afterVisit = await pending(db, id);
    assert.equal(afterVisit.pending, true);
    await db.query("update wallet_passes set pushed_at = now() where card_id = $1", [id]);
    await db.query("update loyalty_cards set code = $2 where id = $1", [id, code()]);
    const afterReissue = await pending(db, id);
    assert.equal(afterReissue.pending, true);
    assert.ok(afterReissue.changed_at > afterVisit.changed_at, "a later change moves changed_at forward");
    const since = await db.query("select card_id from wallet_updated_serials_v1('nobody', $1)", [afterVisit.changed_at]);
    assert.equal(since.rowCount, 0);
  }],
  ["wallet_reissue_revokes_every_copy", async db => {
    const { id: tenant } = await restaurant(db);
    const id = await card(db, tenant);
    const oldDigest = await digestOf(db, id);
    await issue(db, tenant, id, hash("token"), true);
    await register(db, id, hash("token"), "device-1");
    const reissued = await value(db, "select loyalty_reissue_card($1, $2) as value", [id, tenant]);
    assert.ok(reissued);
    const row = (await db.query(`select apple_token_hash, google_object, google_retired, generation, credential_digest, pushed_at
      from wallet_passes where card_id = $1`, [id])).rows[0];
    assert.equal(row.apple_token_hash, null, "the old Apple token no longer authorizes anything");
    assert.equal(row.google_object, false);
    assert.deepEqual(row.google_retired, [0], "the old Google object is queued to be retired");
    assert.equal(row.generation, 1, "the next Google object gets a new id");
    assert.equal(row.credential_digest, await digestOf(db, id));
    assert.equal(row.pushed_at, null);
    assert.equal((await db.query("select 1 from wallet_registrations where card_id = $1", [id])).rowCount, 0);
    assert.equal(await register(db, id, hash("token"), "device-1"), "unauthorized");
    assert.equal(await issue(db, tenant, id, hash("token"), false, oldDigest), null, "no pass for the old code");
    assert.equal(await issue(db, tenant, id, hash("new-token")), 1);
  }],
  ["wallet_pass_deleted_with_the_card", async db => {
    const { id: tenant } = await restaurant(db);
    const id = await card(db, tenant);
    await issue(db, tenant, id);
    await register(db, id, hash("token"), "device-1");
    await db.query(`insert into loyalty_visits (card_id, restaurant_id, visit_day, actor_email)
      values ($1, $2, current_date, 'sql-contract')`, [id, tenant]);
    await db.query("delete from loyalty_cards where id = $1", [id]);
    assert.equal((await db.query("select 1 from wallet_passes where card_id = $1", [id])).rowCount, 0);
    assert.equal((await db.query("select 1 from wallet_registrations where card_id = $1", [id])).rowCount, 0);
  }],
];
