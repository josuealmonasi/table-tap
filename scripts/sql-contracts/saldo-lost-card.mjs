import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { refused, value } from "./fixtures.mjs";
import { debit, digest, key, login } from "./saldo-fixtures.mjs";
import { desk, onlineLoad } from "./saldo-refunds-fixtures.mjs";

// A lost card: one manager freezes and asks, a different one decides.

const freeze = (db, f, actor) => value(db, "select saldo_freeze_v1($1, $2, $3, 'Reported lost', $4) as value",
  [f.tenant, f.card.id, actor, key()]);
const ask = (db, f, actor, action, funding, { clientKey = key(), account = f.card.id, reason = "Showed the receipt" } = {}) =>
  value(db, "select saldo_request_card_change_v1($1, $2, $3, $4, $5, $6, $7) as value",
    [f.tenant, account, actor, action, funding, reason, clientKey]);
const decide = (db, f, request, actor, approve = true, tenant = f.tenant) =>
  value(db, "select saldo_decide_card_request_v1($1, $2, $3, $4) as value", [tenant, request, actor, approve]);
const status = (db, f) => value(db, "select status as value from saldo_accounts where id = $1", [f.card.id]);

/** A frozen account with one credited top-up, and two managers. */
async function lost(db) {
  const f = await desk(db);
  const top = await onlineLoad(db, f, 10000);
  const funding = await value(db, "select id as value from saldo_fundings where account_id = $1 and status = 'credited'", [f.card.id]);
  const [one, two] = [await login(db, f.tenant, "manager"), await login(db, f.tenant, "manager")];
  await freeze(db, f, one);
  return { f, top, funding, one, two };
}

export const saldoLostCardCases = [
  ["saldo_lost_card_new_code_needs_a_second_person_and_stops_the_old_one", async db => {
    const { f, funding, one, two } = await lost(db);
    const clientKey = key();
    const asked = await ask(db, f, one, "reissue", funding, { clientKey });
    assert.deepEqual(await ask(db, f, one, "reissue", funding, { clientKey }), { ...asked, replayed: true });
    await refused(db, "saldo_refused:key_reused", () => ask(db, f, one, "unfreeze", null, { clientKey }));
    await refused(db, "saldo_refused:request_pending", () => ask(db, f, two, "unfreeze", null));
    await refused(db, "saldo_refused:same_approver", () => decide(db, f, asked.id, one));
    assert.equal(await status(db, f), "frozen");
    const done = await decide(db, f, asked.id, two);
    assert.match(done.code, /^[0-9A-F]{32}$/);
    assert.equal(await status(db, f), "active");
    await refused(db, "saldo_refused:credential", () => debit(db, f.tenant, f.card.id, f.card.digest, 1000));
    await debit(db, f.tenant, f.card.id, await digest(db, done.card_id), 1000);
    const audit = await value(db, `select jsonb_agg(jsonb_build_object('a', actor_id, 'b', approver_id, 'e', evidence_ref)) as value
      from saldo_audit where account_id = $1 and action = 'reissue'`, [f.card.id]);
    assert.equal(audit.length, 1);
    assert.deepEqual([audit[0].a, audit[0].b], [one, two]);
    assert.match(audit[0].e, /^Folio \d+$/);
  }],
  ["saldo_lost_card_answers_the_code_again_only_to_the_same_person_and_briefly", async db => {
    const { f, funding, one, two } = await lost(db);
    const asked = await ask(db, f, one, "reissue", funding);
    const done = await decide(db, f, asked.id, two);
    const again = await decide(db, f, asked.id, two);
    assert.deepEqual([again.code, again.replayed], [done.code, true]);
    await refused(db, "saldo_refused:request_decided", () => decide(db, f, asked.id, one));
    await refused(db, "saldo_refused:request_decided", () => decide(db, f, asked.id, f.owner ?? one));
    await refused(db, "saldo_refused:request_decided", () => decide(db, f, asked.id, two, false));
    await db.query("update saldo_card_requests set decided_at = now() - interval '16 minutes' where id = $1", [asked.id]);
    await refused(db, "saldo_refused:request_decided", () => decide(db, f, asked.id, two));
  }],
  ["saldo_lost_card_found_again_keeps_its_code_and_a_rejection_changes_nothing", async db => {
    const { f, one, two } = await lost(db);
    const withdrawn = await ask(db, f, one, "unfreeze", null);
    assert.equal((await decide(db, f, withdrawn.id, one, false)).status, "rejected");
    assert.equal(await status(db, f), "frozen");
    const asked = await ask(db, f, one, "unfreeze", null);
    assert.equal((await decide(db, f, asked.id, two)).code, null);
    assert.equal(await status(db, f), "active");
    await debit(db, f.tenant, f.card.id, f.card.digest, 1000);
    await refused(db, "saldo_refused:not_frozen", () => ask(db, f, one, "unfreeze", null));
  }],
  ["saldo_lost_card_refuses_strangers_cashiers_and_someone_elses_receipt", async db => {
    const { f, funding, one, two } = await lost(db);
    const cashier = await login(db, f.tenant, "cashier");
    const other = await lost(db);
    await refused(db, "saldo_refused:role", () => ask(db, f, cashier, "reissue", funding));
    await refused(db, "saldo_refused:role", () => ask(db, f, other.one, "reissue", funding));
    await refused(db, "saldo_refused:account", () => ask(db, f, one, "reissue", funding, { account: other.f.card.id }));
    await refused(db, "saldo_refused:evidence", () => ask(db, f, one, "reissue", null));
    await refused(db, "saldo_refused:evidence", () => ask(db, f, one, "reissue", other.funding));
    await refused(db, "saldo_refused:reason", () => ask(db, f, one, "reissue", funding, { reason: "  " }));
    await refused(db, "saldo_refused:card_request", () => ask(db, f, one, "delete", funding));
    const asked = await ask(db, f, one, "reissue", funding);
    await refused(db, "saldo_refused:role", () => decide(db, f, asked.id, cashier));
    await refused(db, "saldo_refused:card_request", () => decide(db, f, asked.id, other.one, true, other.f.tenant));
    await refused(db, "saldo_refused:card_request", () => decide(db, f, randomUUID(), two));
    await db.query("delete from staff where user_id = $1", [one]);
    await refused(db, "saldo_refused:role", () => decide(db, f, asked.id, two));
    assert.equal(await status(db, f), "frozen");
  }],
  ["saldo_lost_card_a_lone_owner_decides_alone", async db => {
    const f = await desk(db);
    const alone = () => value(db, "select saldo_sole_owner_v1($1, $2) as value", [f.tenant, f.owner]);
    await onlineLoad(db, f, 10000);
    const funding = await value(db, "select id as value from saldo_fundings where account_id = $1 and status = 'credited'", [f.card.id]);
    await freeze(db, f, f.owner);
    const first = await ask(db, f, f.owner, "unfreeze", null);
    // With a manager on the team, there is somebody to ask; a cashier is not one.
    assert.equal(await alone(), false);
    await refused(db, "saldo_refused:same_approver", () => decide(db, f, first.id, f.owner));
    await db.query("delete from staff where restaurant_id = $1", [f.tenant]);
    const cashier = await login(db, f.tenant, "cashier");
    assert.equal(await alone(), true);
    assert.equal(await value(db, "select saldo_sole_owner_v1($1, $2) as value", [f.tenant, cashier]), false);
    await refused(db, "saldo_refused:role", () => decide(db, f, first.id, cashier));
    assert.equal((await decide(db, f, first.id, f.owner)).status, "approved");
    assert.equal(await status(db, f), "active");
    await freeze(db, f, f.owner);
    const second = await ask(db, f, f.owner, "reissue", funding);
    assert.match((await decide(db, f, second.id, f.owner)).code, /^[0-9A-F]{32}$/);
    assert.equal(await status(db, f), "active");
    assert.equal(await value(db, `select count(*)::int as value from saldo_audit where account_id = $1
      and actor_id = $2 and approver_id = $2`, [f.card.id, f.owner]), 2);
  }],
];
