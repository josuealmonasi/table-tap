import type Stripe from "stripe";
import { stripeLiveMode } from "@/lib/diner-checkout";
import type { SaldoDb } from "./call";
import { isUuid } from "./load-request";
import { recordAttempt, type SaldoRefund } from "./refunds";

interface Attempt {
  id: string;
  funding_id: string;
  amount_cents: number;
  status: SaldoRefund["status"];
  stripe_account_id: string;
  livemode: boolean;
  stripe_payment_intent: string;
  stripe_refund_id: string | null;
  idempotency_key: string;
}

/**
 * Ask Stripe for one attempt of a saldo refund, on the charge, connected
 * account and mode it was saved with, and record the answer. Safe to repeat:
 * a refund already known is read again, one Stripe made but we never recorded
 * is found by its attempt id, and a new one goes under the attempt's own key.
 * Throws when the outcome is not known: the attempt stays open and recovery
 * asks again. True once Stripe says succeeded.
 */
export async function sendRefundAttempt(db: SaldoDb, client: Stripe, restaurantId: string, attemptId: string): Promise<boolean> {
  const { data, error } = await db.from("saldo_refund_attempts")
    .select("id, funding_id, amount_cents, status, stripe_account_id, livemode, stripe_payment_intent, stripe_refund_id, idempotency_key")
    .eq("restaurant_id", restaurantId).eq("id", attemptId).maybeSingle<Attempt>();
  if (error || !data) throw new Error(`Could not read the saldo refund attempt: ${error?.message ?? "missing"}`);
  if (data.status !== "pending") return data.status === "succeeded";
  if (data.livemode !== stripeLiveMode()) throw new Error("Saldo refund attempt belongs to the other Stripe mode");
  const options = { stripeAccount: data.stripe_account_id };
  const refund = data.stripe_refund_id
    ? await client.refunds.retrieve(data.stripe_refund_id, options)
    : await sentBefore(client, data) ?? await client.refunds.create({
      payment_intent: data.stripe_payment_intent, amount: Number(data.amount_cents),
      metadata: { saldo_refund_attempt: data.id, saldo_funding: data.funding_id },
    }, { ...options, idempotencyKey: data.idempotency_key });
  const recorded = await recordAttempt(db, restaurantId, data.id, refund,
    { stripeAccount: data.stripe_account_id, livemode: data.livemode });
  if (!recorded.ok) throw new Error(`Could not record the saldo refund: ${recorded.refusal ?? recorded.error}`);
  return recorded.data.status === "succeeded";
}

/**
 * The refund an earlier call made and could not record. Stripe forgets an
 * idempotency key after a day, so the key alone would let a late retry refund
 * twice. Only our own attempt id matches: a refund made by hand in the Stripe
 * dashboard never does.
 */
async function sentBefore(client: Stripe, attempt: Attempt): Promise<Stripe.Refund | undefined> {
  const made = await client.refunds.list({ payment_intent: attempt.stripe_payment_intent, limit: 100 },
    { stripeAccount: attempt.stripe_account_id });
  const own = made.data.find(refund => saldoRefundAttemptId(refund) === attempt.id);
  if (!own && made.has_more) throw new Error("Too many refunds on this charge to tell whether this one was sent");
  return own;
}

/** The attempt a Stripe refund was sent for, from the metadata sendRefundAttempt set on it. */
export function saldoRefundAttemptId(refund: Pick<Stripe.Refund, "metadata">): string | null {
  const id = refund.metadata?.saldo_refund_attempt;
  return isUuid(id) ? id : null;
}

/**
 * A signed Connect event about one of our refunds: pending, succeeded or
 * failed, even after it had succeeded. One that does not match its attempt
 * (account, mode, charge, refund, currency, amount) is logged and left alone;
 * a database error throws so Stripe sends the event again.
 */
export async function recordRefundEvent(db: SaldoDb, refund: Stripe.Refund, account: string | undefined,
  livemode: boolean): Promise<void> {
  const attemptId = saldoRefundAttemptId(refund);
  if (!attemptId || !account) return;
  const { data, error } = await db.from("saldo_refund_attempts").select("restaurant_id")
    .eq("id", attemptId).eq("stripe_account_id", account).maybeSingle<{ restaurant_id: string }>();
  if (error) throw new Error(`Could not read the saldo refund attempt: ${error.message}`);
  if (!data) {
    console.warn("Saldo refund event for an unknown attempt", { attemptId, account });
    return;
  }
  const recorded = await recordAttempt(db, data.restaurant_id, attemptId, refund, { stripeAccount: account, livemode });
  if (recorded.ok) return;
  if (recorded.refusal) {
    console.warn("Saldo refund event does not match its attempt", { attemptId, refusal: recorded.refusal });
    return;
  }
  throw new Error(`Could not record the saldo refund event: ${recorded.error}`);
}

/**
 * Send the attempt a manager's decision just opened and answer where it
 * stands. The decision is saved either way: one that could not be sent or
 * recorded stays pending, and recovery sends it again.
 */
export async function sendAfterDecision(db: SaldoDb, restaurantId: string, decided: SaldoRefund): Promise<SaldoRefund["status"]> {
  if (!decided.attempt_id) return decided.status;
  try {
    const { stripe } = await import("@/lib/stripe");
    if (await sendRefundAttempt(db, stripe, restaurantId, decided.attempt_id)) return "succeeded";
  } catch (error) {
    console.error("Saldo refund attempt left for recovery", decided.attempt_id, error);
    return "pending";
  }
  const { data } = await db.from("saldo_refund_attempts").select("status")
    .eq("restaurant_id", restaurantId).eq("id", decided.attempt_id).maybeSingle<{ status: SaldoRefund["status"] }>();
  return data?.status ?? "pending";
}
