import type Stripe from "stripe";
import { stripeLiveMode, type ConnectContext } from "@/lib/diner-checkout";
import { RecoveryEvidenceError } from "@/lib/recovery/evidence-error";
import { createAdminClient } from "@/lib/supabase/admin";
import type { SaldoDb } from "./call";
import { creditOnlineLoad, expireOnlineLoad } from "./loads";
import { readQueuedCharge } from "./charge-refunds";
import { sendSaldoRefund } from "./refund-obligation";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A Checkout session that tops up saldo, never an order. */
export function isSaldoSession(session: Stripe.Checkout.Session): boolean {
  return Boolean(session.metadata?.saldo_funding);
}

/** The attempt a session names, once the event's own account and mode are ours. */
function attemptOf(session: Stripe.Checkout.Session, context: ConnectContext) {
  if (!context.account || context.livemode !== stripeLiveMode() || session.livemode !== context.livemode) {
    throw new RecoveryEvidenceError("Saldo checkout event account or mode does not match");
  }
  const fundingId = session.metadata?.saldo_funding ?? "";
  const restaurantId = session.metadata?.restaurant_id ?? "";
  if (!UUID.test(fundingId) || !UUID.test(restaurantId)) throw new RecoveryEvidenceError("Saldo checkout names no attempt");
  return { fundingId, restaurantId, stripeAccount: context.account, livemode: context.livemode };
}

function refusedAsEvidence(refusal: string | null, error?: string): Error {
  return refusal === "funding" || refusal === "funding_mismatch"
    ? new RecoveryEvidenceError(`Saldo checkout does not match its attempt (${refusal})`)
    : new Error(`Could not settle the saldo checkout: ${refusal ?? error}`);
}

/**
 * A session Stripe says is complete. Credited once, and only when the signed
 * event (or recovery's own read) and the saved attempt agree on account, mode,
 * session, currency, amount and intent. A capture that cannot be credited is
 * owed back: its refund is sent now, and recovery retries it if this fails.
 */
export async function settleSaldoSession(session: Stripe.Checkout.Session, context: ConnectContext,
  client?: Stripe, db: SaldoDb = createAdminClient()): Promise<void> {
  const attempt = attemptOf(session, context);
  if (session.status !== "complete" || session.payment_status !== "paid") return;
  const intent = typeof session.payment_intent === "string" ? session.payment_intent : session.payment_intent?.id;
  if (!intent) throw new RecoveryEvidenceError("Paid saldo checkout has no payment intent");
  const credited = await creditOnlineLoad(db, attempt.restaurantId, attempt.fundingId, {
    sessionId: session.id, stripeAccount: attempt.stripeAccount, livemode: attempt.livemode,
    currency: session.currency ?? "", amountCents: session.amount_total ?? -1, paymentIntent: intent,
  });
  if (!credited.ok) throw refusedAsEvidence(credited.refusal, credited.refusal ? undefined : credited.error);
  // A refund made in Stripe may have been reported before this credit (PR 5c).
  await readQueuedCharge(db, client, attempt.restaurantId, attempt.fundingId);
  if (credited.data.status === "refund_due" && credited.data.obligation_id) {
    const stripe = client ?? (await import("@/lib/stripe")).stripe;
    // The obligation is durable; a failed send is retried by recovery.
    await sendSaldoRefund(db, stripe, attempt.restaurantId, credited.data.obligation_id)
      .catch(error => console.error("Saldo refund obligation left for recovery", credited.data.obligation_id, error));
  }
}

/** A session that expired unpaid: its reservation is cancelled and the headroom returns. */
export async function expireSaldoSession(session: Stripe.Checkout.Session, context: ConnectContext,
  db: SaldoDb = createAdminClient()): Promise<void> {
  const attempt = attemptOf(session, context);
  const expired = await expireOnlineLoad(db, attempt.restaurantId, attempt.fundingId,
    { sessionId: session.id, stripeAccount: attempt.stripeAccount, livemode: attempt.livemode }, "checkout.session.expired");
  if (!expired.ok) throw refusedAsEvidence(expired.refusal, expired.refusal ? undefined : expired.error);
}
