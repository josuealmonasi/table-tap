import assert from "node:assert/strict";
import { code, flush, order, refused, value } from "./fixtures.mjs";
import { debit, hold, key, load } from "./saldo-fixtures.mjs";
import { disputeOf, held, report, standing, clawEntries } from "./saldo-disputes-fixtures.mjs";
import { count, desk, onlineLoad, refund } from "./saldo-refunds-fixtures.mjs";
import { quoteBill, settle } from "./saldo-spend.mjs";

// Saldo, PR 5c: a dispute freezes what is left of its own top-up, releases it
// when won and debits it once when lost. What was spent is the restaurant's
// shortfall. Evidence that is missing or disagrees freezes and never debits.

const spend = (db, f, cents) => debit(db, f.tenant, f.card.id, f.card.digest, cents);

export const saldoDisputeCases = [
  ["saldo_dispute_freezes_an_unspent_top_up_until_it_is_won", async db => {
    const f = await desk(db);
    const top = await onlineLoad(db, f, 10000);
    const d = disputeOf(top);
    await report(db, f, d, "needs_response", [-10000]);
    assert.deepEqual(await held(db, d), { status: "open", frozen: 10000, debited: 0, short: 0 });
    assert.deepEqual(await standing(db, f), [10000, 10000, 0]);
    await refused(db, "saldo_refused:insufficient", () => spend(db, f, 1));
    await refused(db, "saldo_refused:insufficient", () => hold(db, f.tenant, f.card.id, f.card.digest, 1));
    await refused(db, "saldo_refused:disputed", () => refund(db, f, top.funding_id, 1));
    await report(db, f, d, "needs_response", [-10000]);
    assert.deepEqual(await standing(db, f), [10000, 10000, 0], "the same evidence again");
    await report(db, f, d, "won", [-10000, 10000]);
    await report(db, f, d, "won", [-10000, 10000]);
    assert.deepEqual(await held(db, d), { status: "released", frozen: 0, debited: 0, short: 0 });
    assert.deepEqual(await standing(db, f), [10000, 0, 10000]);
    assert.deepEqual(await clawEntries(db, f), []);
    await spend(db, f, 10000);
    await flush(db);
  }],
  ["saldo_dispute_lost_debits_only_what_was_frozen_and_only_once", async db => {
    const f = await desk(db);
    const top = await onlineLoad(db, f, 10000);
    await spend(db, f, 3000);
    const d = disputeOf(top);
    await report(db, f, d, "under_review", [-10000]);
    assert.deepEqual(await held(db, d), { status: "open", frozen: 7000, debited: 0, short: 3000 });
    for (const status of ["lost", "lost", "under_review"]) await report(db, f, d, status, [-10000]);
    assert.deepEqual(await held(db, d), { status: "applied", frozen: 0, debited: 7000, short: 3000 });
    assert.deepEqual(await standing(db, f), [0, 0, 0]);
    assert.deepEqual(await clawEntries(db, f), [["clawback", -7000]]);
    assert.equal(await count(db, "saldo_entries where account_id = $1 and kind = 'spend'", [f.card.id]), 1, "the sale stays paid");
  }],
  ["saldo_dispute_first_heard_of_when_lost_debits_once", async db => {
    const f = await desk(db);
    const d = disputeOf(await onlineLoad(db, f, 10000));
    await report(db, f, d, "lost", [-10000]);
    await report(db, f, d, "needs_response", [-10000]);
    assert.deepEqual(await held(db, d), { status: "applied", frozen: 0, debited: 10000, short: 0 });
    assert.deepEqual(await standing(db, f), [0, 0, 0]);
  }],
  ["saldo_dispute_of_a_spent_top_up_is_all_shortfall_and_spares_the_others", async db => {
    const f = await desk(db);
    const first = await onlineLoad(db, f, 10000);
    await spend(db, f, 10000);
    const second = await onlineLoad(db, f, 5000);
    const d = disputeOf(first);
    await report(db, f, d, "needs_response", [-10000]);
    assert.deepEqual(await held(db, d), { status: "open", frozen: 0, debited: 0, short: 10000 });
    assert.deepEqual(await standing(db, f), [5000, 0, 5000]);
    await report(db, f, d, "lost", [-10000]);
    assert.deepEqual(await held(db, d), { status: "applied", frozen: 0, debited: 0, short: 10000 });
    assert.deepEqual(await clawEntries(db, f), []);
    // Spending draws the oldest lot first, never what is frozen on it.
    const third = await onlineLoad(db, f, 4000);
    await report(db, f, disputeOf(second), "needs_response", [-5000]);
    await spend(db, f, 4000);
    assert.equal(await value(db, `select d.amount_cents::int as value from saldo_lot_draws d join saldo_lots l on l.id = d.lot_id
      join saldo_fundings x on x.entry_id = l.entry_id where x.id = $1`, [third.funding_id]), 4000);
    assert.deepEqual(await standing(db, f), [5000, 5000, 0]);
  }],
  ["saldo_inquiry_freezes_only_once_stripe_takes_the_money", async db => {
    const f = await desk(db);
    const d = disputeOf(await onlineLoad(db, f, 10000));
    for (const status of ["warning_needs_response", "warning_under_review", "warning_closed"]) {
      await report(db, f, d, status);
      assert.equal(await held(db, d), null, status);
    }
    assert.deepEqual(await standing(db, f), [10000, 0, 10000]);
    await report(db, f, d, "warning_under_review", [-10000]);
    assert.deepEqual(await held(db, d), { status: "open", frozen: 10000, debited: 0, short: 0 });
    await report(db, f, d, "warning_closed", [-10000]);
    assert.equal((await held(db, d)).status, "review", "closed without giving the money back: a person looks");
    await report(db, f, d, "warning_closed", [-10000, 10000]);
    assert.deepEqual(await standing(db, f), [10000, 0, 10000]);
  }],
  ["saldo_dispute_won_stays_frozen_until_the_money_is_back", async db => {
    const f = await desk(db);
    const d = disputeOf(await onlineLoad(db, f, 10000));
    assert.equal(await report(db, f, d, "won", [-10000]), false, "the event keeps waiting");
    assert.deepEqual(await held(db, d), { status: "open", frozen: 10000, debited: 0, short: 0 });
    await report(db, f, d, "won", [-10000, 4000]);
    assert.deepEqual(await standing(db, f), [10000, 10000, 0], "half back is not back");
    await report(db, f, d, "won", [-10000, 4000, 6000]);
    assert.deepEqual(await standing(db, f), [10000, 0, 10000]);
  }],
  ["saldo_dispute_lost_without_its_whole_evidence_never_debits", async db => {
    const f = await desk(db);
    const d = disputeOf(await onlineLoad(db, f, 10000));
    await report(db, f, d, "lost");
    assert.deepEqual(await held(db, d), { status: "open", frozen: 10000, debited: 0, short: 0 });
    await report(db, f, d, "lost", [-6000]);
    assert.deepEqual(await held(db, d), { status: "review", frozen: 10000, debited: 0, short: 0 });
    await report(db, f, d, "lost", [-6000, -4000]);
    assert.deepEqual(await held(db, d), { status: "applied", frozen: 0, debited: 10000, short: 0 });
  }],
  ["saldo_dispute_that_contradicts_its_top_up_freezes_it_all_for_review", async db => {
    const f = await desk(db);
    for (const over of [{ currency: "USD" }, { amount: 10001 }, { amount: 0 }]) {
      const d = disputeOf(await onlineLoad(db, f, 10000), over);
      await report(db, f, d, "needs_response", [-5000]);
      await report(db, f, d, "lost", [-5000, -5000]);
      assert.deepEqual(await held(db, d), { status: "review", frozen: 10000, debited: 0, short: 0 }, JSON.stringify(over));
    }
    const foreign = disputeOf(await onlineLoad(db, f, 10000));
    await report(db, f, foreign, "lost", [-10000], { currency: "USD" });
    assert.equal((await held(db, foreign)).status, "review", "settled in another currency");
    assert.deepEqual(await clawEntries(db, f), []);
  }],
  ["saldo_dispute_of_another_charge_account_or_mode_touches_nothing", async db => {
    const f = await desk(db);
    const top = await onlineLoad(db, f, 10000);
    for (const over of [{ intent: `pi_test_${code()}` }, { intent: null }, { account: `acct_${code()}` }, { livemode: true }]) {
      const d = disputeOf(top, over);
      await report(db, f, d, "lost", [-10000], { matched: false, restaurant: null });
      assert.equal(await held(db, d), null, JSON.stringify(over));
    }
    assert.deepEqual(await standing(db, f), [10000, 0, 10000]);
    // A top-up's charge attributed to someone else is refused, never applied.
    const other = await desk(db);
    await refused(db, "Conflicting dispute ownership", () => report(db, f, disputeOf(top), "lost", [-10000], { restaurant: other.tenant }));
  }],
  ["saldo_dispute_releases_live_holds_it_no_longer_covers", async db => {
    const f = await desk(db);
    f.staff = f.manager;
    const top = await onlineLoad(db, f, 10000);
    await load(db, f.tenant, f.card.id, 2000);
    const bill = await order(db, f.tenant, { total: 100 });
    const quote = await quoteBill(db, f, [bill], { ceiling: 10000 });
    const small = await hold(db, f.tenant, f.card.id, f.card.digest, 1000);
    const d = disputeOf(top);
    await report(db, f, d, "needs_response", [-10000]);
    assert.deepEqual(await held(db, d), { status: "open", frozen: 10000, debited: 0, short: 0 });
    assert.equal((await standing(db, f))[1], 10000);
    const active = await count(db, "saldo_holds where account_id = $1 and status = 'active'", [f.card.id]);
    assert.ok(active <= 1, "only a hold that still fits survives");
    await refused(db, "saldo_refused:insufficient", () => settle(db, f, quote));
    assert.equal(await value(db, "select paid as value from orders where id = $1", [bill]), false);
    assert.ok(small.hold_id);
  }],
  ["saldo_dispute_reaches_a_frozen_account_a_deleted_card_and_saldo_switched_off", async db => {
    const f = await desk(db);
    const frozen = disputeOf(await onlineLoad(db, f, 10000));
    await value(db, "select saldo_freeze_v1($1, $2, $3, 'Customer reported the card lost', $4) as value", [f.tenant, f.card.id, f.owner, key()]);
    await report(db, f, frozen, "lost", [-10000]);
    assert.equal((await held(db, frozen)).debited, 10000);
    const g = await desk(db);
    const gone = disputeOf(await onlineLoad(db, g, 10000));
    await spend(db, g, 10000);
    await db.query("delete from loyalty_cards where id = $1", [g.card.card]);
    await value(db, "select saldo_configure_v1($1, $2, false, null, $3) as value", [g.tenant, g.owner, key()]);
    await db.query("update restaurants set plan = 'carta' where id = $1", [g.tenant]);
    await report(db, g, gone, "needs_response", [-10000]);
    await report(db, g, gone, "lost", [-10000]);
    assert.deepEqual(await held(db, gone), { status: "applied", frozen: 0, debited: 0, short: 10000 });
  }],
  ["saldo_dispute_blocks_deleting_its_restaurant_until_it_ends", async db => {
    const f = await desk(db);
    const d = disputeOf(await onlineLoad(db, f, 10000));
    await spend(db, f, 10000);
    const outstanding = () => value(db, "select saldo_outstanding_v1($1, null) as value", [f.tenant]);
    assert.equal(await outstanding(), false);
    await report(db, f, d, "needs_response", [-10000]);
    assert.equal(await outstanding(), true);
    assert.equal((await value(db, "select admin_delete_restaurant($1, true) as value", [f.tenant])).outcome, "dispute");
    await refused(db, "saldo_refused:restaurant_has_balance", () => db.query("delete from restaurants where id = $1", [f.tenant]));
    await report(db, f, d, "lost", [-10000]);
    assert.equal(await outstanding(), false);
  }],
];
