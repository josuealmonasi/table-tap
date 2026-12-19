import assert from "node:assert/strict";
import { code, flush, value } from "./fixtures.mjs";
import { balance } from "./saldo-fixtures.mjs";

// Saldo, PR 5c: what the dispute and dashboard refund cases share. `f` is a
// desk and `load` an online top-up (saldo-refunds-fixtures.mjs).

/** A Stripe dispute of a top-up's charge, before anything is reported about it. */
export const disputeOf = (load, over = {}) => ({ id: `dp_test_${code()}`, charge: `ch_test_${code()}`, account: load.account,
  livemode: false, intent: load.intent, amount: load.amount_cents, currency: "MXN", ...over });

/**
 * One verified reading of the case, written as the dispute worker writes it:
 * queued, claimed and finished. `moved` is every balance transaction Stripe
 * lists so far, signed, in centavos; the same place is the same transaction.
 * Answers whether the event is finished.
 */
export async function report(db, f, d, status, moved = [], { matched = true, restaurant = f.tenant, currency = d.currency } = {}) {
  const event = await value(db, `select enqueue_stripe_dispute_event($1, $2, $3, $4, $5, 'charge.dispute.updated', now()) as value`,
    [d.account, d.livemode, `evt_test_${code()}`, d.id, d.intent]);
  const claim = await value(db, "select claim_stripe_dispute_event($1) as value", [event]);
  const movements = moved.map((amount, i) => ({ stripe_balance_transaction_id: `txn_${d.id}_${i}`, provider_type: "adjustment",
    amount_minor: amount, fee_minor: 0, net_minor: amount, currency, provider_created_at: "2026-12-18T12:00:00Z", fee_details: [] }));
  const finished = await value(db, "select finish_stripe_dispute_event($1, $2, $3, $4) as value", [event, claim.claim_token,
    { restaurant_id: restaurant, stripe_charge_id: d.charge, stripe_payment_intent: d.intent, amount_minor: d.amount,
      currency: d.currency, status, reason: "fraudulent", provider_created_at: "2026-12-18T11:00:00Z", matched },
    JSON.stringify(movements)]);
  await flush(db);
  return finished;
}

const split = async (db, where, id) => (await db.query(`select c.status, c.frozen_cents::int as frozen, c.debited_cents::int as debited,
    c.shortfall_cents::int as short from saldo_clawbacks c left join stripe_disputes d on d.id = c.dispute_id where ${where} = $1`, [id])).rows[0] ?? null;

/** Where a dispute stands on its top-up, or null when it claims nothing. */
export const held = (db, d) => split(db, "d.stripe_dispute_id", d.id);
/** The same for a refund made in Stripe's dashboard. */
export const taken = (db, refundId) => split(db, "c.stripe_refund_id", refundId);

/** Posted, frozen by disputes and available, checking the books on the way. */
export async function standing(db, f) {
  const b = await balance(db, f.tenant, f.card.id);
  assert.equal(b.available_cents, b.posted_cents - b.held_cents - b.disputed_cents);
  assert.ok(b.available_cents >= 0, "available is never negative");
  const lots = await value(db, `select (coalesce(sum(l.amount_cents), 0)
      - coalesce((select sum(d.amount_cents) from saldo_lot_draws d where d.account_id = $1), 0)
      + coalesce((select sum(r.amount_cents) from saldo_lot_returns r where r.account_id = $1), 0))::int as value
    from saldo_lots l where l.account_id = $1`, [f.card.id]);
  assert.equal(lots, b.posted_cents, "the journal is what the lots hold");
  return [b.posted_cents, b.disputed_cents, b.available_cents];
}

/** Record a refund Stripe lists on a top-up's charge that is not ours. */
export function dashboard(db, f, load, refundId, cents, status = "succeeded", { claim = null, ...wrong } = {}) {
  const facts = { tenant: f.tenant, account: load.account, livemode: false, intent: load.intent, currency: "mxn", ...wrong };
  return value(db, "select saldo_record_dashboard_refund_v1($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) as value",
    [facts.tenant, load.funding_id, refundId, status, facts.account, facts.livemode, facts.intent, facts.currency, cents, claim]);
}

export const refundId = () => `re_test_${code()}`;

/** Journal entries of clawbacks on the account, oldest first. */
export const clawEntries = async (db, f) => (await db.query(`select kind, delta_cents::int as cents from saldo_entries
  where account_id = $1 and source_type = 'saldo_clawback' order by created_at, source_ref`, [f.card.id])).rows.map(e => [e.kind, e.cents]);
