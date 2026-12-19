import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { flush, refused, value } from "./fixtures.mjs";
import { debit } from "./saldo-fixtures.mjs";
import { clawEntries, disputeOf, held, report, standing } from "./saldo-disputes-fixtures.mjs";
import { desk, onlineLoad } from "./saldo-refunds-fixtures.mjs";

// Saldo, PR 6: a chargeback whose figures contradict its top-up, settled by the
// platform admin from the facts they saw, and a charge that could not be read.

const ADMIN = randomUUID();
const cases = async (db, f) => (await value(db, "select saldo_stuck_cases_v1(200) as value")).filter(c => c.restaurant_id === f.tenant);
const resolve = (db, f, item, outcome, { evidence = item.evidence, note = "Checked in Stripe", tenant = f.tenant, actor = ADMIN } = {}) =>
  value(db, "select saldo_resolve_clawback_v1($1, $2, $3, $4, $5, $6) as value", [tenant, item.id, outcome, evidence, note, actor]);

/** A top-up of $100 with $30 spent, whose lost dispute shows only $60 withdrawn. */
async function stuck(db) {
  const f = await desk(db);
  const top = await onlineLoad(db, f, 10000);
  await debit(db, f.tenant, f.card.id, f.card.digest, 3000);
  const d = disputeOf(top);
  await report(db, f, d, "lost", [-6000]);
  assert.deepEqual(await held(db, d), { status: "review", frozen: 7000, debited: 0, short: 3000 });
  return { f, d, item: (await cases(db, f))[0] };
}

export const saldoStuckCases = [
  ["saldo_stuck_case_shows_what_stripe_says_beside_the_top_up", async db => {
    const { f, d, item } = await stuck(db);
    assert.equal((await cases(db, f)).length, 1);
    assert.deepEqual([item.kind, item.stripe_id, item.provider_status, item.disputed_minor, item.topup_cents, item.frozen_cents, item.shortfall_cents],
      ["dispute", d.id, "lost", 10000, 10000, 7000, 3000]);
    assert.deepEqual(item.moved, [{ currency: "MXN", amount_minor: -6000 }]);
    assert.ok(!JSON.stringify(item).includes(f.card.digest), "never the card");
  }],
  ["saldo_stuck_case_settled_as_taken_debits_once_and_unblocks_the_restaurant", async db => {
    const { f, d, item } = await stuck(db);
    assert.deepEqual(await resolve(db, f, item, "taken"), { status: "applied", replayed: false });
    assert.deepEqual(await resolve(db, f, item, "taken"), { status: "applied", replayed: true });
    await flush(db);
    assert.deepEqual(await held(db, d), { status: "applied", frozen: 0, debited: 7000, short: 3000 });
    assert.deepEqual(await standing(db, f), [0, 0, 0]);
    assert.deepEqual(await clawEntries(db, f), [["clawback", -7000]]);
    assert.deepEqual(await cases(db, f), []);
    assert.equal(await value(db, "select saldo_outstanding_v1($1, null) as value", [f.tenant]), false);
    await refused(db, "saldo_refused:not_in_review", () => resolve(db, f, item, "returned"));
  }],
  ["saldo_stuck_case_settled_as_returned_stays_settled_until_the_facts_move", async db => {
    const { f, d, item } = await stuck(db);
    await resolve(db, f, item, "returned");
    await flush(db);
    assert.deepEqual(await standing(db, f), [7000, 0, 7000]);
    await report(db, f, d, "lost", [-6000]);
    assert.equal((await held(db, d)).status, "released", "the same facts again");
    assert.deepEqual(await standing(db, f), [7000, 0, 7000]);
    await report(db, f, d, "lost", [-6000, -4000]);
    assert.deepEqual(await held(db, d), { status: "applied", frozen: 0, debited: 7000, short: 3000 }, "the rest left after all");
    assert.deepEqual(await standing(db, f), [0, 0, 0]);
  }],
  ["saldo_stuck_case_settled_as_taken_is_undone_when_stripe_returns_the_money", async db => {
    const { f, d, item } = await stuck(db);
    await resolve(db, f, item, "taken");
    await report(db, f, d, "won", [-6000, 6000]);
    assert.equal((await held(db, d)).status, "released");
    assert.deepEqual(await standing(db, f), [7000, 0, 7000]);
  }],
  ["saldo_stuck_case_refuses_a_stale_look_a_stranger_and_no_reason", async db => {
    const { f, d, item } = await stuck(db);
    const other = await desk(db);
    await refused(db, "saldo_refused:clawback", () => resolve(db, f, item, "taken", { tenant: other.tenant }));
    await refused(db, "saldo_refused:outcome", () => resolve(db, f, item, "forget"));
    for (const note of [null, "  ", "x".repeat(501)]) await refused(db, "saldo_refused:note", () => resolve(db, f, item, "taken", { note }));
    await refused(db, "saldo_refused:note", () => resolve(db, f, item, "taken", { actor: null }));
    await refused(db, "saldo_refused:evidence_moved", () => resolve(db, f, item, "taken", { evidence: null }));
    await report(db, f, d, "lost", [-6000, -1000]);
    await refused(db, "saldo_refused:evidence_moved", () => resolve(db, f, item, "taken"));
    assert.deepEqual(await standing(db, f), [7000, 7000, 0], "still frozen");
  }],
  ["saldo_stuck_charge_is_read_again_only_when_it_was_given_up", async db => {
    const f = await desk(db);
    const top = await onlineLoad(db, f, 10000);
    const read = await value(db, "select saldo_queue_charge_read_v1($1, false, $2) as value", [top.account, top.intent]);
    const retry = tenant => value(db, "select saldo_retry_charge_read_v1($1, $2) as value", [tenant, read]);
    assert.equal(await retry(f.tenant), false);
    for (const [from, to] of [[null, 1], [1, 2], [2, 3]]) {
      assert.equal(await value(db, "select saldo_count_charge_read_failure_v1($1, $2, $3, $4) as value", [f.tenant, read, from, to]), true);
    }
    assert.deepEqual((await cases(db, f)).map(c => [c.kind, c.stripe_id]), [["charge", top.intent]]);
    assert.equal(await retry((await desk(db)).tenant), false);
    assert.equal(await retry(f.tenant), true);
    assert.deepEqual(await cases(db, f), []);
  }],
];
