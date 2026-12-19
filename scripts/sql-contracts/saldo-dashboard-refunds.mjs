import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { code, flush, refused, value } from "./fixtures.mjs";
import { debit } from "./saldo-fixtures.mjs";
import { credit, online } from "./saldo-loads.mjs";
import { clawEntries, dashboard, refundId, standing, taken } from "./saldo-disputes-fixtures.mjs";
import { answer, count, desk, onlineLoad, refund } from "./saldo-refunds-fixtures.mjs";

// Saldo, PR 5c: a refund made by hand in Stripe's dashboard. Taken once from
// what is left of its own top-up, put back exactly when it fails, and never
// mistaken for a refund of ours.

const queue = (db, load) => value(db, "select saldo_queue_charge_read_v1($1, false, $2) as value", [load.account, load.intent]);
const finish = (db, f, read, generation) => value(db, "select saldo_finish_charge_read_v1($1, $2, $3) as value", [f.tenant, read, generation]);

export const saldoDashboardRefundCases = [
  ["saldo_dashboard_refund_debits_what_is_left_once_and_records_the_rest", async db => {
    const f = await desk(db);
    const top = await onlineLoad(db, f, 10000);
    await onlineLoad(db, f, 5000);
    await debit(db, f.tenant, f.card.id, f.card.digest, 3000);
    const re = refundId();
    for (const status of ["pending", "succeeded", "succeeded", "pending"]) await dashboard(db, f, top, re, 9000, status);
    await flush(db);
    assert.deepEqual(await taken(db, re), { status: "applied", frozen: 0, debited: 7000, short: 2000 });
    assert.deepEqual(await standing(db, f), [5000, 0, 5000], "the other top-up is not touched");
    assert.deepEqual(await clawEntries(db, f), [["clawback", -7000]]);
  }],
  ["saldo_dashboard_refund_that_fails_puts_back_exactly_what_it_took", async db => {
    const f = await desk(db);
    const top = await onlineLoad(db, f, 10000);
    await debit(db, f.tenant, f.card.id, f.card.digest, 3000);
    const re = refundId();
    await dashboard(db, f, top, re, 10000);
    // Failed is final: an older answer read later takes nothing again.
    for (const status of ["failed", "failed", "succeeded", "canceled"]) await dashboard(db, f, top, re, 10000, status);
    await flush(db);
    assert.deepEqual(await taken(db, re), { status: "released", frozen: 0, debited: 0, short: 0 });
    assert.deepEqual(await standing(db, f), [7000, 0, 7000]);
    assert.deepEqual(await clawEntries(db, f), [["clawback", -7000], ["clawback_reversal", 7000]]);
    const never = refundId();
    await dashboard(db, f, top, never, 1000, "failed");
    await dashboard(db, f, top, never, 1000, "succeeded");
    assert.deepEqual(await taken(db, never), { status: "released", frozen: 0, debited: 0, short: 0 }, "first heard of as failed");
    assert.deepEqual(await standing(db, f), [7000, 0, 7000]);
  }],
  ["saldo_dashboard_refund_is_never_matched_to_one_of_ours", async db => {
    const f = await desk(db);
    const top = await onlineLoad(db, f, 10000);
    const ours = await refund(db, f, top.funding_id, 4000);
    const re = refundId();
    await dashboard(db, f, top, re, 4000);
    assert.equal(await value(db, "select status as value from saldo_refund_attempts where id = $1", [ours.attempt_id]), "pending");
    assert.deepEqual(await standing(db, f), [2000, 0, 2000], "same amount, two refunds");
    // Ours, recorded first by its own path, is not taken a second time.
    const own = refundId();
    await answer(db, f, top, ours.attempt_id, "succeeded", { refundId: own });
    assert.equal((await dashboard(db, f, top, own, 4000)).outcome, "ours");
    assert.deepEqual(await standing(db, f), [2000, 0, 2000]);
    await flush(db);
  }],
  ["saldo_dashboard_refund_that_only_says_it_is_ours_is_still_taken", async db => {
    const f = await desk(db);
    const top = await onlineLoad(db, f, 10000), other = await onlineLoad(db, f, 5000);
    const ours = await refund(db, f, top.funding_id, 4000), claim = ours.attempt_id;
    const own = refundId();
    // Ours, made at Stripe and not recorded yet: taking it would charge the customer twice.
    assert.equal((await dashboard(db, f, top, own, 4000, "succeeded", { claim })).outcome, "unsettled");
    assert.deepEqual(await standing(db, f), [11000, 0, 11000]);
    // The same name on another amount, another top-up, or a refund nobody made.
    await dashboard(db, f, top, refundId(), 1000, "succeeded", { claim });
    await dashboard(db, f, other, refundId(), 4000, "succeeded", { claim });
    await dashboard(db, f, top, refundId(), 500, "succeeded", { claim: randomUUID() });
    assert.deepEqual(await standing(db, f), [5500, 0, 5500]);
    // Once ours is recorded, a second refund wearing its name is a stranger's.
    await answer(db, f, top, claim, "succeeded", { refundId: own });
    assert.equal((await dashboard(db, f, top, own, 4000, "succeeded", { claim })).outcome, "ours");
    await dashboard(db, f, top, refundId(), 4000, "succeeded", { claim });
    await flush(db);
    assert.deepEqual(await standing(db, f), [1500, 0, 1500]);
  }],
  ["saldo_dashboard_refund_refuses_facts_that_are_not_its_top_ups", async db => {
    const f = await desk(db);
    const top = await onlineLoad(db, f, 10000);
    const re = refundId();
    for (const wrong of [{ account: `acct_${code()}` }, { livemode: true }, { intent: `pi_test_${code()}` }, { intent: null }, { currency: "usd" }]) {
      await refused(db, "saldo_refused:refund_mismatch", () => dashboard(db, f, top, re, 1000, "succeeded", wrong));
    }
    for (const cents of [0, -1, 10001, null]) await refused(db, "saldo_refused:refund_mismatch", () => dashboard(db, f, top, re, cents));
    for (const status of [null, "refunded"]) await refused(db, "saldo_refused:refund_mismatch", () => dashboard(db, f, top, re, 1000, status));
    await refused(db, "saldo_refused:refund_mismatch", () => dashboard(db, f, top, "ch_not_a_refund", 1000));
    await refused(db, "saldo_refused:funding", () => dashboard(db, f, { ...top, funding_id: randomUUID() }, re, 1000));
    const other = await desk(db);
    await refused(db, "saldo_refused:funding", () => dashboard(db, f, top, re, 1000, "succeeded", { tenant: other.tenant }));
    await dashboard(db, f, top, re, 1000);
    await refused(db, "saldo_refused:refund_mismatch", () => dashboard(db, f, top, re, 2000));
    const second = await onlineLoad(db, f, 5000);
    await refused(db, "saldo_refused:refund_mismatch", () => dashboard(db, f, second, re, 1000));
    assert.deepEqual(await standing(db, f), [14000, 0, 14000]);
  }],
  ["saldo_charge_reading_is_queued_once_and_survives_a_newer_event", async db => {
    const f = await desk(db);
    const top = await onlineLoad(db, f, 10000);
    await debit(db, f.tenant, f.card.id, f.card.digest, 10000);
    assert.equal(await queue(db, { ...top, intent: `pi_test_${code()}` }), null);
    assert.equal(await queue(db, { ...top, account: `acct_${code()}` }), null);
    const read = await queue(db, top);
    assert.equal(await queue(db, top), read);
    assert.equal(await value(db, "select saldo_outstanding_v1($1, null) as value", [f.tenant]), true);
    assert.equal(await finish(db, f, read, 1), false, "an event came while the first reading ran");
    assert.equal(await finish(db, f, read, 2), true);
    assert.equal(await value(db, "select saldo_outstanding_v1($1, null) as value", [f.tenant]), false);
  }],
  ["saldo_dashboard_refund_reported_before_the_credit_is_read_once_it_lands", async db => {
    const f = await desk(db);
    const top = { ...await online(db, f.tenant, f.card, 10000), intent: `pi_test_${code()}` };
    assert.equal(await queue(db, top), null);
    assert.equal(await count(db, "unmatched_refund_notices where stripe_payment_intent = $1", [top.intent]), 1);
    await credit(db, f.tenant, top, { intent: top.intent });
    assert.equal(await count(db, "unmatched_refund_notices where stripe_payment_intent = $1", [top.intent]), 0);
    assert.equal(await count(db, "saldo_charge_reads where funding_id = $1", [top.funding_id]), 1);
    await flush(db);
  }],
  ["saldo_clawbacks_exist_only_with_their_debits", async db => {
    const f = await desk(db);
    const top = await onlineLoad(db, f, 10000);
    const re = refundId();
    await dashboard(db, f, top, re, 4000);
    await flush(db);
    await refused(db, "a saldo clawback and its debits do not match", () =>
      db.query("update saldo_clawbacks set debited_cents = 3000, shortfall_cents = 1000 where stripe_refund_id = $1", [re]));
    await refused(db, "a saldo clawback moves forward only", () =>
      db.query("update saldo_clawbacks set amount_cents = 1 where stripe_refund_id = $1", [re]));
    await refused(db, "saldo rows are never deleted", () => db.query("delete from saldo_clawbacks where stripe_refund_id = $1", [re]));
  }],
];
