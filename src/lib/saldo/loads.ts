import type Stripe from "stripe";
import { callSaldo, type SaldoDb } from "./call";
import type { SaldoResult } from "./types";

/**
 * Saldo loads (PR 3 of 6): one adapter per SQL function in schema.sql
 * ("Saldo, PR 3 of 6"). Each takes the restaurant money lock and re-checks
 * everything under it. A funding is one load's evidence and receipt.
 */

export type SaldoRail = "stripe_checkout" | "cash" | "terminal";
export type FundingStatus = "pending" | "credited" | "cancelled" | "refund_due";

export interface SaldoFunding {
  funding_id: string;
  account_id: string;
  reservation_id: string;
  rail: SaldoRail;
  status: FundingStatus;
  amount_cents: number;
  currency: "MXN";
  source_ref: string | null;
  stripe_account_id: string | null;
  livemode: boolean | null;
  stripe_params: Stripe.Checkout.SessionCreateParams | null;
  entry_id: string | null;
  folio: number | null;
  credited_at: string | null;
  failure_reason: string | null;
  obligation_id: string | null;
  replayed: boolean;
}

export interface OpenOnlineLoad {
  fundingId: string;
  accountId: string;
  digest: string;
  amountCents: number;
  livemode: boolean;
  stripeParams: Stripe.Checkout.SessionCreateParams;
  expiresAt: string;
}

export function openOnlineLoad(db: SaldoDb, restaurantId: string, load: OpenOnlineLoad, clientKey: string):
  Promise<SaldoResult<SaldoFunding>> {
  return callSaldo(db, "saldo_open_online_load_v1", { p_restaurant: restaurantId, p_funding: load.fundingId,
    p_account: load.accountId, p_digest: load.digest, p_amount_cents: load.amountCents, p_livemode: load.livemode,
    p_stripe_params: load.stripeParams, p_expires_at: load.expiresAt, p_client_key: clientKey });
}

export function bindOnlineLoad(db: SaldoDb, restaurantId: string, fundingId: string, sessionId: string):
  Promise<SaldoResult<SaldoFunding>> {
  return callSaldo(db, "saldo_bind_online_load_v1", { p_restaurant: restaurantId, p_funding: fundingId, p_session: sessionId });
}

/** What Stripe reports about a paid session; the SQL compares every fact with the saved attempt. */
export interface PaidFacts {
  sessionId: string;
  stripeAccount: string;
  livemode: boolean;
  currency: string;
  amountCents: number;
  paymentIntent: string;
}

export function creditOnlineLoad(db: SaldoDb, restaurantId: string, fundingId: string, facts: PaidFacts):
  Promise<SaldoResult<SaldoFunding>> {
  return callSaldo(db, "saldo_credit_online_load_v1", { p_restaurant: restaurantId, p_funding: fundingId,
    p_session: facts.sessionId, p_stripe_account: facts.stripeAccount, p_livemode: facts.livemode,
    p_currency: facts.currency, p_amount_cents: facts.amountCents, p_payment_intent: facts.paymentIntent });
}

/** A session that expired, or (sessionId null) a page that was never opened. */
export function expireOnlineLoad(db: SaldoDb, restaurantId: string, fundingId: string,
  origin: { sessionId: string | null; stripeAccount: string; livemode: boolean }, reason: string):
  Promise<SaldoResult<SaldoFunding>> {
  return callSaldo(db, "saldo_expire_online_load_v1", { p_restaurant: restaurantId, p_funding: fundingId,
    p_session: origin.sessionId, p_stripe_account: origin.stripeAccount, p_livemode: origin.livemode, p_reason: reason });
}

export interface TillLoad {
  accountId: string;
  digest: string;
  amountCents: number;
  rail: "cash" | "terminal";
  cashierId: string;
  terminalRef: string | null;
}

export function tillLoad(db: SaldoDb, restaurantId: string, load: TillLoad, clientKey: string):
  Promise<SaldoResult<SaldoFunding>> {
  return callSaldo(db, "saldo_till_load_v1", { p_restaurant: restaurantId, p_account: load.accountId,
    p_digest: load.digest, p_amount_cents: load.amountCents, p_rail: load.rail, p_cashier: load.cashierId,
    p_terminal_ref: load.terminalRef, p_client_key: clientKey });
}

export function finishRefundObligation(db: SaldoDb, restaurantId: string, obligationId: string,
  refund: { id: string; status: string | null; amount: number }):
  Promise<SaldoResult<{ obligation_id: string; status: "due" | "refunded" | "failed"; stripe_refund_id: string }>> {
  return callSaldo(db, "saldo_finish_refund_obligation_v1", { p_restaurant: restaurantId, p_obligation: obligationId,
    p_refund_id: refund.id, p_refund_status: refund.status ?? "pending", p_amount_cents: refund.amount });
}

/** A refund Stripe reports failed after the fact: the obligation is owed again. */
export function failRefundObligation(db: SaldoDb, restaurantId: string, obligationId: string,
  refund: { id: string; amount: number; stripeAccount: string; livemode: boolean }):
  Promise<SaldoResult<{ obligation_id: string; status: "failed"; stripe_refund_id: string }>> {
  return callSaldo(db, "saldo_fail_refund_obligation_v1", { p_restaurant: restaurantId, p_obligation: obligationId,
    p_refund_id: refund.id, p_stripe_account: refund.stripeAccount, p_livemode: refund.livemode,
    p_amount_cents: refund.amount });
}
