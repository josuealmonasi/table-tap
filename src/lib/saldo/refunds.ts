import type Stripe from "stripe";
import { callSaldo, type SaldoDb } from "./call";
import type { SaldoResult } from "./types";

/**
 * Giving a top-up back, and settling a refund that failed (schema.sql,
 * "Saldo, PR 5b"). One adapter per SQL function; each takes the restaurant
 * money lock and re-checks everything under it, the actor's role included.
 */

/** A refund of a top-up, or a captured load owed back, in one shape. */
export interface SaldoRefund {
  kind: "refund" | "obligation";
  id: string;
  funding_id: string;
  account_id: string;
  amount_cents: number;
  currency: "MXN";
  status: "pending" | "succeeded" | "failed";
  /** The attempt Stripe still has to answer, if any. */
  attempt_id: string | null;
  paid_by: "stripe" | "cash" | "terminal" | null;
  replayed: boolean;
}

export type RefundCase = { kind: SaldoRefund["kind"]; id: string };
export type SettleAction = "retry" | "cash" | "terminal";

/** Take up to what is left of one top-up off the balance, to go back the way it came. */
export function refundLoad(db: SaldoDb, restaurantId: string, fundingId: string, amountCents: number,
  terminalRef: string | null, actorId: string, clientKey: string): Promise<SaldoResult<SaldoRefund>> {
  return callSaldo(db, "saldo_refund_load_v1", { p_restaurant: restaurantId, p_funding: fundingId,
    p_amount_cents: amountCents, p_terminal_ref: terminalRef, p_actor: actorId, p_client_key: clientKey });
}

/** Settle a failed refund one way: ask Stripe again, or record the money handed back. */
export function settleRefund(db: SaldoDb, restaurantId: string, target: RefundCase, action: SettleAction,
  terminalRef: string | null, actorId: string, clientKey: string): Promise<SaldoResult<SaldoRefund>> {
  return callSaldo(db, "saldo_settle_refund_v1", { p_restaurant: restaurantId,
    p_refund: target.kind === "refund" ? target.id : null, p_obligation: target.kind === "obligation" ? target.id : null,
    p_action: action, p_terminal_ref: terminalRef, p_actor: actorId, p_client_key: clientKey });
}

/** What Stripe says about an attempt; the SQL compares every fact with the saved one. */
export function recordAttempt(db: SaldoDb, restaurantId: string, attemptId: string, refund: Stripe.Refund,
  origin: { stripeAccount: string; livemode: boolean }): Promise<SaldoResult<SaldoRefund>> {
  const intent = typeof refund.payment_intent === "string" ? refund.payment_intent : refund.payment_intent?.id;
  return callSaldo(db, "saldo_record_attempt_v1", { p_restaurant: restaurantId, p_attempt: attemptId,
    p_refund_id: refund.id, p_refund_status: refund.status ?? "pending", p_stripe_account: origin.stripeAccount,
    p_livemode: origin.livemode, p_payment_intent: intent ?? null, p_currency: refund.currency,
    p_amount_cents: refund.amount });
}
