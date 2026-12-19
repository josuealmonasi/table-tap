import assert from "node:assert/strict";
import { code, flush, order, refused, value } from "./fixtures.mjs";
import { debit, login } from "./saldo-fixtures.mjs";
import { credit, online } from "./saldo-loads.mjs";
import { clawEntries, dashboard, disputeOf, held, refundId, report, standing, taken } from "./saldo-disputes-fixtures.mjs";
import { answer, count, desk, onlineLoad, refund, settle as settleRefund } from "./saldo-refunds-fixtures.mjs";
import { cancel } from "./saldo-returns-fixtures.mjs";
import { quoteBill, settle } from "./saldo-spend.mjs";

// Saldo, PR 5c: a dispute, a refund of ours, a dashboard refund and a returned
// sale on one top-up, in every order, never take the same value twice.

/** A sale of `pesos` paid whole with the balance. */
async function sale(db, f, pesos) {
  f.staff ??= await login(db, f.tenant, "cashier");
  const id = await order(db, f.tenant, { total: pesos });
  await settle(db, f, await quoteBill(db, f, [id]));
  await flush(db);
  return id;
}

export const saldoDisputeOrderCases = [
  ["saldo_dispute_reported_before_the_credit_freezes_it_as_it_lands", async db => {
    const f = await desk(db);
    const top = { ...await online(db, f.tenant, f.card, 10000), intent: `pi_test_${code()}` };
    const d = disputeOf(top);
    await report(db, f, d, "needs_response", [-10000], { matched: false });
    assert.equal(await held(db, d), null);
    await credit(db, f.tenant, top, { intent: top.intent });
    await flush(db);
    assert.deepEqual(await held(db, d), { status: "open", frozen: 10000, debited: 0, short: 0 });
    assert.deepEqual(await standing(db, f), [10000, 10000, 0]);
    assert.equal(await count(db, "stripe_dispute_events where stripe_dispute_id = $1 and state = 'pending'", [d.id]), 1, "read again to be matched");
    await credit(db, f.tenant, top, { intent: top.intent });
    await report(db, f, d, "lost", [-10000]);
    assert.deepEqual(await held(db, d), { status: "applied", frozen: 0, debited: 10000, short: 0 });
  }],
  ["saldo_dispute_of_a_load_never_credited_takes_nothing_and_waits", async db => {
    const f = await desk(db);
    const top = { ...await online(db, f.tenant, f.card, 10000), intent: `pi_test_${code()}` };
    await value(db, "select saldo_expire_online_load_v1($1, $2, $3, $4, false, 'expired') as value", [f.tenant, top.funding_id, top.session, top.account]);
    const owed = await credit(db, f.tenant, top, { intent: top.intent });
    assert.equal(owed.status, "refund_due");
    const d = disputeOf(top);
    await report(db, f, d, "needs_response", [-10000]);
    assert.deepEqual(await held(db, d), { status: "open", frozen: 0, debited: 0, short: 0 });
    await value(db, "select saldo_finish_refund_obligation_v1($1, $2, $3, 'failed', 10000) as value", [f.tenant, owed.obligation_id, refundId()]);
    const target = { kind: "obligation", id: owed.obligation_id };
    await refused(db, "saldo_refused:disputed", () => settleRefund(db, f, target, "retry"));
    await report(db, f, d, "lost", [-10000]);
    await refused(db, "saldo_refused:charge_returned", () => settleRefund(db, f, target, "retry"));
    assert.equal(await value(db, "select saldo_outstanding_v1($1, null) as value", [f.tenant]), false, "the bank returned it");
    assert.deepEqual(await standing(db, f), [0, 0, 0]);
  }],
  ["saldo_refund_of_ours_before_a_dispute_leaves_it_only_the_rest", async db => {
    const f = await desk(db);
    const top = await onlineLoad(db, f, 10000);
    const given = await refund(db, f, top.funding_id, 4000);
    const d = disputeOf(top);
    await report(db, f, d, "needs_response", [-10000]);
    assert.deepEqual(await held(db, d), { status: "open", frozen: 6000, debited: 0, short: 4000 });
    assert.deepEqual(await standing(db, f), [6000, 6000, 0]);
    // Ours fails while the bank decides: nobody pays it again meanwhile, nor after the bank took it all.
    await answer(db, f, top, given.attempt_id, "failed");
    for (const action of ["retry", "cash"]) await refused(db, "saldo_refused:disputed", () => settleRefund(db, f, given, action));
    await report(db, f, d, "lost", [-10000]);
    assert.deepEqual(await held(db, d), { status: "applied", frozen: 0, debited: 6000, short: 4000 });
    for (const action of ["retry", "cash"]) await refused(db, "saldo_refused:charge_returned", () => settleRefund(db, f, given, action));
    assert.equal(await value(db, "select saldo_outstanding_v1($1, null) as value", [f.tenant]), false);
  }],
  ["saldo_refund_of_ours_waits_for_a_dispute_and_goes_out_once_it_is_won", async db => {
    const f = await desk(db);
    const top = await onlineLoad(db, f, 10000);
    const d = disputeOf(top, { amount: 4000 });
    await report(db, f, d, "needs_response", [-4000]);
    assert.deepEqual(await standing(db, f), [10000, 4000, 6000]);
    await refused(db, "saldo_refused:disputed", () => refund(db, f, top.funding_id, 1000));
    await report(db, f, d, "won", [-4000, 4000]);
    assert.equal((await refund(db, f, top.funding_id, 10000)).status, "pending");
    assert.deepEqual(await standing(db, f), [0, 0, 0]);
  }],
  ["saldo_dispute_then_dashboard_refund_share_one_top_up", async db => {
    const f = await desk(db);
    const top = await onlineLoad(db, f, 10000);
    const d = disputeOf(top, { amount: 6000 });
    const re = refundId();
    await report(db, f, d, "needs_response", [-6000]);
    await dashboard(db, f, top, re, 5000);
    await flush(db);
    assert.deepEqual(await taken(db, re), { status: "applied", frozen: 0, debited: 4000, short: 1000 });
    assert.deepEqual(await standing(db, f), [6000, 6000, 0]);
    await report(db, f, d, "won", [-6000, 6000]);
    assert.deepEqual(await taken(db, re), { status: "applied", frozen: 0, debited: 5000, short: 0 }, "what was released covers the refund first");
    assert.deepEqual(await standing(db, f), [5000, 0, 5000]);
  }],
  ["saldo_dashboard_refund_then_dispute_share_one_top_up", async db => {
    const f = await desk(db);
    const top = await onlineLoad(db, f, 10000);
    const d = disputeOf(top, { amount: 6000 });
    const re = refundId();
    await dashboard(db, f, top, re, 5000);
    await report(db, f, d, "needs_response", [-6000]);
    assert.deepEqual(await held(db, d), { status: "open", frozen: 5000, debited: 0, short: 1000 });
    await dashboard(db, f, top, re, 5000, "failed");
    await flush(db);
    assert.deepEqual(await held(db, d), { status: "open", frozen: 6000, debited: 0, short: 0 });
    assert.deepEqual(await standing(db, f), [10000, 6000, 4000]);
    await report(db, f, d, "lost", [-6000]);
    assert.deepEqual(await standing(db, f), [4000, 0, 4000]);
  }],
  ["saldo_sale_returned_after_a_dispute_covers_its_shortfall_first", async db => {
    const f = await desk(db);
    const top = await onlineLoad(db, f, 10000);
    const [first, second] = [await sale(db, f, 30), await sale(db, f, 20)];
    const d = disputeOf(top);
    await report(db, f, d, "needs_response", [-10000]);
    assert.deepEqual(await held(db, d), { status: "open", frozen: 5000, debited: 0, short: 5000 });
    await cancel(db, f, first);
    await flush(db);
    assert.deepEqual(await held(db, d), { status: "open", frozen: 8000, debited: 0, short: 2000 });
    await report(db, f, d, "lost", [-10000]);
    await cancel(db, f, second);
    await flush(db);
    assert.deepEqual(await held(db, d), { status: "applied", frozen: 0, debited: 10000, short: 0 });
    assert.deepEqual(await standing(db, f), [0, 0, 0]);
    assert.deepEqual(await clawEntries(db, f), [["clawback", -8000], ["clawback", -2000]]);
  }],
  ["saldo_dispute_won_after_it_was_lost_puts_back_exactly_what_it_took", async db => {
    const f = await desk(db);
    const top = await onlineLoad(db, f, 10000);
    await debit(db, f.tenant, f.card.id, f.card.digest, 3000);
    const d = disputeOf(top);
    await report(db, f, d, "lost", [-10000]);
    await report(db, f, d, "won", [-10000]);
    assert.equal((await held(db, d)).status, "applied", "won, but the money is not back");
    await report(db, f, d, "won", [-10000, 10000]);
    await report(db, f, d, "lost", [-10000, 10000]);
    assert.deepEqual(await held(db, d), { status: "released", frozen: 0, debited: 0, short: 0 }, "an old answer does not take it again");
    assert.deepEqual(await standing(db, f), [7000, 0, 7000]);
    assert.deepEqual(await clawEntries(db, f), [["clawback", -7000], ["clawback_reversal", 7000]]);
    await report(db, f, d, "lost", [-10000, 10000, -10000]);
    assert.deepEqual(await held(db, d), { status: "applied", frozen: 0, debited: 7000, short: 3000 }, "taken out again");
  }],
  ["saldo_two_disputes_of_one_charge_never_freeze_the_same_value", async db => {
    const f = await desk(db);
    const top = await onlineLoad(db, f, 10000);
    const [first, second] = [disputeOf(top, { amount: 7000 }), disputeOf(top, { amount: 7000 })];
    await report(db, f, first, "needs_response", [-7000]);
    await report(db, f, second, "needs_response", [-7000]);
    assert.deepEqual([await held(db, first), await held(db, second)].map(x => [x.frozen, x.short]), [[7000, 0], [3000, 4000]]);
    await report(db, f, first, "won", [-7000, 7000]);
    assert.deepEqual(await held(db, second), { status: "open", frozen: 7000, debited: 0, short: 0 });
    assert.deepEqual(await standing(db, f), [10000, 7000, 3000]);
  }],
  ["saldo_disputes_and_dashboard_refunds_wait_for_the_restaurant_money_lock", async (db, connect) => {
    const f = await desk(db);
    const top = await onlineLoad(db, f, 10000);
    await debit(db, f.tenant, f.card.id, f.card.digest, 10000);
    const second = await connect();
    try {
      for (const write of [() => second.query("select saldo_record_dashboard_refund_v1($1, $2, $3, 'succeeded', $4, false, $5, 'mxn', 10000, null)",
        [f.tenant, top.funding_id, refundId(), top.account, top.intent]), () => second.query("select saldo_finish_charge_read_v1($1, $2, 1)", [f.tenant, top.funding_id])]) {
        await second.query("begin");
        await second.query("set local lock_timeout = '300ms'");
        await assert.rejects(write(), { code: "55P03" });
        await second.query("rollback");
      }
    } finally {
      await second.query("rollback");
      second.release();
    }
  }],
];
