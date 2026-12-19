import assert from "node:assert/strict";
import { code, flush, refused, value } from "./fixtures.mjs";
import { figures, key, login, venue } from "./saldo-fixtures.mjs";
import { openShift, owedLoad, till } from "./saldo-loads.mjs";
import { answer, count, desk, drawer, onlineLoad, refund, settle } from "./saldo-refunds-fixtures.mjs";

// Saldo, PR 5b: a refund Stripe failed is still owed and is settled once. Asked
// again or paid by hand, never both, and neither while its outcome is unknown.
// The same for a refund of a top-up and for a captured load owed back (PR 3).

const finishFirst = (db, f, owed, refundId, status) => value(db,
  "select saldo_finish_refund_obligation_v1($1, $2, $3, $4, $5) as value", [f.tenant, owed.obligation, refundId, status, owed.amount_cents]);
const failFirst = (db, f, owed, refundId) => value(db,
  "select saldo_fail_refund_obligation_v1($1, $2, $3, $4, false, $5) as value", [f.tenant, owed.obligation, refundId, owed.account, owed.amount_cents]);
const status = (db, table, id) => value(db, `select status as value from ${table} where id = $1`, [id]);

/** A captured load owed back whose first refund failed at Stripe. */
async function failedObligation(db, f, cents = 20000) {
  const owed = await owedLoad(db, f.tenant, f.card, cents);
  const first = `re_test_${code()}`;
  assert.equal((await finishFirst(db, f, owed, first, "failed")).status, "failed");
  return { ...owed, intent: "pi_test_saldo1", first, target: { kind: "obligation", id: owed.obligation } };
}

/** A top-up refund whose only attempt failed at Stripe. */
async function failedRefund(db, f, cents = 20000) {
  const load = await onlineLoad(db, f, cents);
  const given = await refund(db, f, load.funding_id, cents);
  assert.equal((await answer(db, f, load, given.attempt_id, "failed")).status, "failed");
  return { ...load, target: given };
}

export const saldoRefundSettleCases = [
  ["saldo_refund_failure_is_owed_and_never_credits_the_balance_again", async db => {
    const f = await desk(db);
    const load = await onlineLoad(db, f, 50000);
    const given = await refund(db, f, load.funding_id, 50000);
    const refundId = `re_test_${code()}`;
    assert.equal((await answer(db, f, load, given.attempt_id, "pending", { refundId })).status, "pending");
    assert.equal((await answer(db, f, load, given.attempt_id, "succeeded", { refundId })).paid_by, "stripe");
    assert.equal((await answer(db, f, load, given.attempt_id, "pending", { refundId })).status, "succeeded", "a late event changes nothing");
    assert.equal((await answer(db, f, load, given.attempt_id, "failed", { refundId })).status, "failed", "Stripe took it back");
    assert.equal((await answer(db, f, load, given.attempt_id, "succeeded", { refundId })).status, "failed", "an old success does not settle it");
    assert.equal((await figures(db, f.tenant, f.card.id)).posted, 0);
    await refused(db, "saldo_refused:card_has_balance", () => db.query("delete from loyalty_cards where id = $1", [f.card.card]));
    await flush(db);
  }],
  ["saldo_refund_attempt_refuses_facts_that_are_not_its_own", async db => {
    const f = await desk(db);
    const load = await onlineLoad(db, f, 50000);
    const given = await refund(db, f, load.funding_id, 10000);
    for (const wrong of [{ amount: 9999 }, { currency: "usd" }, { account: `acct_${code()}` }, { livemode: true },
      { intent: `pi_test_${code()}` }, { intent: null }, { refundId: "ch_not_a_refund" }, { refundId: null }]) {
      await refused(db, "saldo_refused:refund_mismatch", () => answer(db, f, load, given.attempt_id, "succeeded", wrong));
    }
    const refundId = `re_test_${code()}`;
    await answer(db, f, load, given.attempt_id, "pending", { refundId });
    await refused(db, "saldo_refused:refund_mismatch", () => answer(db, f, load, given.attempt_id, "succeeded"));
    const next = await refund(db, f, load.funding_id, 10000);
    await refused(db, "saldo_refused:refund_mismatch", () => answer(db, f, load, next.attempt_id, "succeeded", { refundId }));
    const other = await venue(db);
    await refused(db, "saldo_refused:refund_attempt", () => answer(db, { tenant: other.id }, load, given.attempt_id, "succeeded", { refundId }));
    assert.equal(await status(db, "saldo_refunds", given.id), "pending");
  }],
  ["saldo_failed_refund_is_tried_again_with_a_new_attempt", async db => {
    for (const make of [failedRefund, failedObligation]) {
      const f = await desk(db);
      const load = await make(db, f);
      const clientKey = key();
      const retried = await settle(db, f, load.target, "retry", { clientKey });
      assert.deepEqual([retried.status, retried.replayed], ["pending", false]);
      assert.equal((await settle(db, f, load.target, "retry", { clientKey })).replayed, true);
      assert.equal(await count(db, "saldo_refund_attempts where id = $1 and attempt_no = 2", [retried.attempt_id]), 1);
      await refused(db, "saldo_refused:key_reused", () => settle(db, f, load.target, "cash", { clientKey }));
      assert.equal((await answer(db, f, load, retried.attempt_id, "succeeded")).status, "succeeded");
      await refused(db, "saldo_refused:refund_settled", () => settle(db, f, load.target, "retry"));
      await flush(db);
      assert.equal((await figures(db, f.tenant, f.card.id)).posted, 0);
      await db.query("delete from loyalty_cards where id = $1", [f.card.card]);
    }
  }],
  ["saldo_failed_refund_is_paid_in_cash_once_and_counts_in_the_drawer", async db => {
    for (const make of [failedRefund, failedObligation]) {
      const f = await desk(db);
      const load = await make(db, f, 8000);
      await refused(db, "saldo_refused:shift", () => settle(db, f, load.target, "cash"));
      const shift = await openShift(db, f.tenant);
      await refused(db, "saldo_refused:terminal_ref", () => settle(db, f, load.target, "cash", { ref: "RETURN-1" }));
      const clientKey = key();
      const paid = await settle(db, f, load.target, "cash", { clientKey });
      assert.deepEqual([paid.status, paid.paid_by, paid.replayed], ["succeeded", "cash", false]);
      assert.equal((await settle(db, f, load.target, "cash", { clientKey })).replayed, true);
      for (const action of ["cash", "retry"]) await refused(db, "saldo_refused:refund_settled", () => settle(db, f, load.target, action));
      assert.deepEqual(await drawer(db, f.tenant, shift), { sales: 0, loads: 0, refunds: 80, expected: 20 });
      await flush(db);
    }
  }],
  ["saldo_failed_refund_is_paid_on_the_terminal_with_a_reference", async db => {
    const f = await desk(db);
    const load = await failedRefund(db, f, 5000);
    await till(db, f.tenant, f.card, 1000, { rail: "terminal", cashier: f.manager, ref: "VOUCHER-1" });
    await refused(db, "saldo_refused:terminal_ref", () => settle(db, f, load.target, "terminal"));
    await refused(db, "saldo_refused:terminal_ref_used", () => settle(db, f, load.target, "terminal", { ref: "VOUCHER-1" }));
    assert.equal((await settle(db, f, load.target, "terminal", { ref: "RETURN-1" })).paid_by, "terminal");
    const owed = await failedObligation(db, f, 5000);
    await refused(db, "saldo_refused:terminal_ref_used", () => settle(db, f, owed.target, "terminal", { ref: "RETURN-1" }));
    await flush(db);
  }],
  ["saldo_refund_with_an_unknown_outcome_blocks_a_retry_and_a_payout", async db => {
    const f = await desk(db);
    await openShift(db, f.tenant);
    const load = await onlineLoad(db, f, 5000);
    const given = await refund(db, f, load.funding_id, 5000);
    const owed = await owedLoad(db, f.tenant, f.card, 5000);
    const unknown = async target => {
      for (const action of ["cash", "retry"]) await refused(db, "saldo_refused:refund_unknown", () => settle(db, f, target, action));
      await refused(db, "saldo_refused:refund_unknown", () => settle(db, f, target, "terminal", { ref: "RETURN-1" }));
    };
    await unknown(given);
    await unknown({ kind: "obligation", id: owed.obligation });
    await finishFirst(db, f, owed, "re_test_first", "failed");
    await settle(db, f, { kind: "obligation", id: owed.obligation }, "retry");
    await unknown({ kind: "obligation", id: owed.obligation });
  }],
  ["saldo_old_failure_never_reopens_an_obligation_settled_another_way", async db => {
    const f = await desk(db);
    await openShift(db, f.tenant);
    const owed = await failedObligation(db, f, 2000);
    const retried = await settle(db, f, owed.target, "retry");
    assert.equal((await failFirst(db, f, owed, owed.first)).status, "retrying", "a repeated event of the first try");
    assert.equal((await finishFirst(db, f, owed, owed.first, "succeeded")).status, "retrying");
    await answer(db, f, owed, retried.attempt_id, "failed");
    await settle(db, f, owed.target, "cash");
    assert.equal((await failFirst(db, f, owed, owed.first)).status, "refunded", "paid in cash: final");
    await refused(db, "saldo_refused:refund_settled", () => settle(db, f, owed.target, "cash"));
    await refused(db, "a settled saldo funding is immutable", () =>
      db.query("update saldo_refund_obligations set status = 'failed' where id = $1", [owed.obligation]));
    assert.equal(await count(db, "saldo_refund_payouts where obligation_id = $1", [owed.obligation]), 1);
  }],
  ["saldo_failed_refund_is_settled_by_a_manager_of_this_restaurant_only", async db => {
    const f = await desk(db);
    await openShift(db, f.tenant);
    const load = await failedRefund(db, f, 5000);
    const owed = await failedObligation(db, f, 5000);
    const cashier = await login(db, f.tenant, "cashier");
    const other = await venue(db);
    for (const [target, gone] of [[load.target, "refund"], [owed.target, "obligation"]]) {
      await refused(db, "saldo_refused:role", () => settle(db, f, target, "cash", { actor: cashier }));
      await refused(db, "saldo_refused:role", () => settle(db, f, target, "retry", { actor: cashier }));
      await refused(db, `saldo_refused:${gone}`, () => settle(db, f, target, "retry", { tenant: other.id, actor: other.owner }));
      await refused(db, "saldo_refused:refund_action", () => settle(db, f, target, "forget"));
      await refused(db, "saldo_refused:terminal_ref", () => settle(db, f, target, "retry", { ref: "RETURN-1" }));
    }
    await refused(db, "saldo_refused:refund", () => db.query("select saldo_settle_refund_v1($1, null, null, 'cash', null, $2, $3)",
      [f.tenant, f.manager, key()]));
    await refused(db, "saldo_refused:client_key", () => settle(db, f, load.target, "retry", { clientKey: "short" }));
  }],
  ["saldo_attempt_failure_count_moves_once_from_what_was_read", async db => {
    const f = await desk(db);
    const load = await onlineLoad(db, f, 5000);
    const given = await refund(db, f, load.funding_id, 5000);
    const move = (previous, next) => value(db, "select saldo_count_attempt_failure_v1($1, $2, $3, $4) as value",
      [f.tenant, given.attempt_id, previous, next]);
    assert.deepEqual([await move(null, 1), await move(null, 1), await move(1, 2)], [true, false, true]);
    await answer(db, f, load, given.attempt_id, "succeeded");
    assert.equal(await move(null, 1), false, "a settled attempt is not counted");
  }],
  ["saldo_refunds_go_with_their_restaurant_once_nothing_is_owed", async db => {
    const f = await desk(db);
    const shift = await openShift(db, f.tenant);
    await settle(db, f, (await failedRefund(db, f, 1000)).target, "cash");
    const owed = await failedObligation(db, f, 1000);
    await answer(db, f, owed, (await settle(db, f, owed.target, "retry")).attempt_id, "succeeded");
    await flush(db);
    assert.equal((await drawer(db, f.tenant, shift)).refunds, 10);
    await db.query("delete from restaurants where id = $1", [f.tenant]);
    for (const table of ["saldo_refunds", "saldo_refund_attempts", "saldo_refund_payouts"]) {
      assert.equal(await count(db, `${table} where restaurant_id = $1`, [f.tenant]), 0, table);
    }
  }],
];
