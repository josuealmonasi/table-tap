import assert from "node:assert/strict";
import { actor, code, flush, order, refused, value } from "./fixtures.mjs";
import { bonus, debit, figures, hold, key, login, venue } from "./saldo-fixtures.mjs";
import { online, openShift, till } from "./saldo-loads.mjs";
import { count, desk, drawer, onlineLoad, refund } from "./saldo-refunds-fixtures.mjs";
import { cancel, lots } from "./saldo-returns-fixtures.mjs";
import { quoteBill, settle as settleQuote } from "./saldo-spend.mjs";

// Saldo, PR 5b: giving a top-up back. Only what is left of that top-up, the
// way it came in, by a manager or the owner; the balance goes down in the same
// transaction. What happens when Stripe fails: saldo-refunds-settle.mjs.

export const saldoRefundCases = [
  ["saldo_refund_online_debits_at_once_and_opens_one_attempt_on_its_own_charge", async db => {
    const f = await desk(db);
    const load = await onlineLoad(db, f, 50000);
    const clientKey = key();
    const given = await refund(db, f, load.funding_id, 20000, { clientKey });
    await flush(db);
    assert.deepEqual([given.kind, given.status, given.amount_cents, given.paid_by, given.replayed], ["refund", "pending", 20000, null, false]);
    assert.deepEqual(await figures(db, f.tenant, f.card.id), { posted: 30000, paid: 30000, bonus: 0, held: 0, pending: 0, available: 30000 });
    const sent = (await db.query("select * from saldo_refund_attempts where id = $1", [given.attempt_id])).rows[0];
    assert.deepEqual([sent.stripe_account_id, sent.livemode, sent.stripe_payment_intent, Number(sent.amount_cents), sent.attempt_no, sent.idempotency_key],
      [load.account, false, load.intent, 20000, 1, `saldo-refund-attempt-${sent.id}`]);
    const again = await refund(db, f, load.funding_id, 20000, { clientKey });
    assert.deepEqual([again.id, again.replayed], [given.id, true], "the same request gives back nothing more");
    await refused(db, "saldo_refused:key_reused", () => refund(db, f, load.funding_id, 20001, { clientKey }));
    await refund(db, f, load.funding_id, 30000);
    await refused(db, "saldo_refused:refund_over_left", () => refund(db, f, load.funding_id, 1));
    assert.equal(await count(db, "saldo_entries where account_id = $1 and kind = 'refund'", [f.card.id]), 2);
  }],
  ["saldo_refund_and_spend_never_use_the_same_value", async db => {
    const f = await desk(db);
    const load = await onlineLoad(db, f, 50000);
    await refund(db, f, load.funding_id, 40000);
    await refused(db, "saldo_refused:insufficient", () => debit(db, f.tenant, f.card.id, f.card.digest, 10001));
    await debit(db, f.tenant, f.card.id, f.card.digest, 6000);
    await refused(db, "saldo_refused:refund_over_left", () => refund(db, f, load.funding_id, 4001));
    await refund(db, f, load.funding_id, 4000);
    await flush(db);
    assert.equal((await figures(db, f.tenant, f.card.id)).posted, 0);
  }],
  ["saldo_refund_is_limited_to_its_own_top_up_and_never_pays_bonus", async db => {
    const f = await desk(db);
    const first = await onlineLoad(db, f, 10000);
    const second = await onlineLoad(db, f, 30000);
    await bonus(db, f.tenant, f.card.id, 5000);
    // Bonus goes first, then the oldest top-up: 5,000 + 7,000 of the first.
    await debit(db, f.tenant, f.card.id, f.card.digest, 12000);
    await bonus(db, f.tenant, f.card.id, 2000);
    await refused(db, "saldo_refused:refund_over_left", () => refund(db, f, first.funding_id, 3001));
    await refund(db, f, first.funding_id, 3000);
    await refund(db, f, second.funding_id, 30000);
    await flush(db);
    assert.deepEqual(await lots(db, f), [["paid", 0], ["paid", 0], ["bonus", 0], ["bonus", 2000]]);
    assert.deepEqual([(await figures(db, f.tenant, f.card.id)).paid, (await figures(db, f.tenant, f.card.id)).bonus], [0, 2000],
      "promotional credit stays on the balance and is never paid out");
  }],
  ["saldo_refund_is_blocked_by_a_live_hold", async db => {
    const f = await desk(db);
    const load = await onlineLoad(db, f, 50000);
    const held = await hold(db, f.tenant, f.card.id, f.card.digest, 20000);
    await refused(db, "saldo_refused:insufficient", () => refund(db, f, load.funding_id, 30001));
    await refund(db, f, load.funding_id, 30000);
    await value(db, "select saldo_release_hold_v1($1, $2) as value", [f.tenant, held.hold_id]);
    await refund(db, f, load.funding_id, 20000);
    await flush(db);
  }],
  ["saldo_refund_refuses_every_other_login_and_restaurant", async db => {
    const f = await desk(db);
    const load = await onlineLoad(db, f, 10000);
    for (const role of ["cashier", "waiter", "kitchen"]) {
      const staff = await login(db, f.tenant, role);
      await refused(db, "saldo_refused:role", () => refund(db, f, load.funding_id, 100, { actor: staff }));
    }
    const other = await venue(db);
    await refused(db, "saldo_refused:role", () => refund(db, f, load.funding_id, 100, { actor: other.owner }));
    await refused(db, "saldo_refused:role", () => refund(db, f, load.funding_id, 100, { actor: null }));
    await refused(db, "saldo_refused:funding", () => refund(db, f, load.funding_id, 100, { tenant: other.id, actor: other.owner }));
    await refused(db, "saldo_refused:client_key", () => refund(db, f, load.funding_id, 100, { clientKey: "short" }));
    for (const cents of [0, -100, null]) await refused(db, "saldo_refused:amount", () => refund(db, f, load.funding_id, cents));
    await refused(db, "saldo_refused:terminal_ref", () => refund(db, f, load.funding_id, 100, { ref: "VOUCHER-1" }));
    const open = await online(db, f.tenant, f.card, 1000);
    await refused(db, "saldo_refused:deposit", () => refund(db, f, open.funding_id, 100));
    assert.equal((await refund(db, f, load.funding_id, 100, { actor: f.owner })).status, "pending", "the owner may");
    await flush(db);
  }],
  ["saldo_refund_in_cash_leaves_the_shift_that_pays_it", async db => {
    const f = await desk(db);
    const taken = await openShift(db, f.tenant);
    const load = await till(db, f.tenant, f.card, 20000, { cashier: f.manager });
    const close = shift => value(db, `select close_cash_shift($1, $2, (cash_shift_totals($1, $2, clock_timestamp())->>'expected')::numeric, $3) as value`,
      [f.tenant, shift, actor]);
    await close(taken);
    await refused(db, "saldo_refused:shift", () => refund(db, f, load.funding_id, 5000));
    const paying = await openShift(db, f.tenant);
    await refused(db, "saldo_refused:terminal_ref", () => refund(db, f, load.funding_id, 5000, { ref: "VOUCHER-1" }));
    await refused(db, "saldo_refused:drawer", () => refund(db, f, load.funding_id, 10001));
    const given = await refund(db, f, load.funding_id, 8000);
    assert.deepEqual([given.status, given.paid_by, given.attempt_id], ["succeeded", "cash", null]);
    assert.deepEqual(await drawer(db, f.tenant, paying), { sales: 0, loads: 0, refunds: 80, expected: 20 });
    assert.deepEqual(await drawer(db, f.tenant, taken), { sales: 0, loads: 200, refunds: 0, expected: 300 }, "the closed shift does not move");
    await refused(db, "saldo_refused:drawer", () => refund(db, f, load.funding_id, 2001));
    assert.equal(Number((await close(paying)).expected), 20);
    await flush(db);
    await refused(db, "saldo ledger rows are immutable", () => db.query("update saldo_refund_payouts set amount_cents = 1 where refund_id = $1", [given.id]));
  }],
  ["saldo_refund_in_cash_refuses_a_shift_in_another_currency", async db => {
    const f = await desk(db);
    const shift = await openShift(db, f.tenant);
    const load = await till(db, f.tenant, f.card, 1000, { cashier: f.manager });
    await value(db, "select close_cash_shift($1, $2, 110, $3) as value", [f.tenant, shift, actor]);
    await db.query("update restaurants set currency = 'USD' where id = $1", [f.tenant]);
    await openShift(db, f.tenant);
    await refused(db, "saldo_refused:shift_currency", () => refund(db, f, load.funding_id, 1000));
  }],
  ["saldo_refund_on_the_terminal_needs_its_own_reference", async db => {
    const f = await desk(db);
    const load = await till(db, f.tenant, f.card, 10000, { rail: "terminal", cashier: f.manager, ref: "VOUCHER-1" });
    await refused(db, "saldo_refused:terminal_ref", () => refund(db, f, load.funding_id, 1000));
    await refused(db, "saldo_refused:terminal_ref", () => refund(db, f, load.funding_id, 1000, { ref: " a " }));
    await refused(db, "saldo_refused:terminal_ref_used", () => refund(db, f, load.funding_id, 1000, { ref: "VOUCHER-1" }));
    const given = await refund(db, f, load.funding_id, 1000, { ref: " RETURN-1 " });
    assert.deepEqual([given.status, given.paid_by], ["succeeded", "terminal"]);
    await refused(db, "saldo_refused:terminal_ref_used", () => refund(db, f, load.funding_id, 1000, { ref: "RETURN-1" }));
    const other = await desk(db);
    const theirs = await till(db, other.tenant, other.card, 1000, { rail: "terminal", cashier: other.manager, ref: "VOUCHER-1" });
    assert.equal((await refund(db, other, theirs.funding_id, 1000, { ref: "RETURN-1" })).status, "succeeded", "unique per restaurant");
    await flush(db);
  }],
  ["saldo_refund_is_the_way_out_when_frozen_switched_off_or_downgraded", async db => {
    const f = await desk(db);
    const load = await onlineLoad(db, f, 30000);
    await value(db, "select saldo_freeze_v1($1, $2, $3, 'Customer reported the card lost', $4) as value", [f.tenant, f.card.id, f.owner, key()]);
    await refund(db, f, load.funding_id, 10000);
    await value(db, "select saldo_configure_v1($1, $2, false, null, $3) as value", [f.tenant, f.owner, key()]);
    await refund(db, f, load.funding_id, 10000);
    await db.query("update restaurants set plan = 'carta' where id = $1", [f.tenant]);
    await refund(db, f, load.funding_id, 10000);
    await flush(db);
    assert.equal((await figures(db, f.tenant, f.card.id)).posted, 0);
  }],
  ["saldo_refund_empties_an_account_whose_card_was_deleted", async db => {
    const f = { ...await desk(db) };
    f.staff = f.manager;
    const load = await onlineLoad(db, f, 10000);
    const sale = await order(db, f.tenant);
    await settleQuote(db, f, await quoteBill(db, f, [sale]));
    await flush(db);
    await db.query("delete from loyalty_cards where id = $1", [f.card.card]);
    await cancel(db, f, sale);
    await flush(db);
    const given = await refund(db, f, load.funding_id, 10000);
    assert.equal((await figures(db, f.tenant, f.card.id)).posted, 0);
    assert.equal(given.status, "pending");
    // Owed until Stripe answers: the restaurant cannot be deleted yet.
    await refused(db, "saldo_refused:restaurant_has_balance", () => db.query("delete from restaurants where id = $1", [f.tenant]));
  }],
  ["saldo_refund_and_its_debit_exist_only_together", async db => {
    const f = await desk(db);
    const load = await onlineLoad(db, f, 10000);
    const given = await refund(db, f, load.funding_id, 1000);
    await flush(db);
    await refused(db, "a saldo refund and its debit do not match", () => db.query(`insert into saldo_entries (restaurant_id, account_id,
        kind, amount_cents, delta_cents, paid_delta_cents, bonus_delta_cents, source_type, source_ref, client_key, request_hash)
      values ($1, $2, 'refund', 100, -100, -100, 0, 'saldo_refund', $3, $4, 'x')`, [f.tenant, f.card.id, code(), key()]));
    await refused(db, "a saldo refund settles on its evidence only", () =>
      db.query("update saldo_refunds set status = 'succeeded', completed_at = now() where id = $1", [given.id]));
    await refused(db, "a settled saldo refund is immutable", () =>
      db.query("update saldo_refunds set amount_cents = 1 where id = $1", [given.id]));
    await refused(db, "saldo rows are never deleted", () => db.query("delete from saldo_refunds where id = $1", [given.id]));
  }],
  ["saldo_refunds_wait_for_the_restaurant_money_lock", async (db, connect) => {
    // Two managers at once: the second waits, so neither reads a lot the other is drawing.
    const f = await desk(db);
    const load = await onlineLoad(db, f, 10000);
    await refund(db, f, load.funding_id, 10000);
    const second = await connect();
    try {
      await second.query("begin");
      await second.query("set local lock_timeout = '300ms'");
      await assert.rejects(refund(second, f, load.funding_id, 10000), { code: "55P03" });
    } finally {
      await second.query("rollback");
      second.release();
    }
  }],
];
