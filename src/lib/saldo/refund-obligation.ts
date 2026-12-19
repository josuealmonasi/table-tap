import type Stripe from "stripe";
import type { SaldoDb } from "./call";
import { failRefundObligation, finishRefundObligation } from "./loads";

interface Obligation {
  id: string;
  funding_id: string;
  amount_cents: number;
  status: "due" | "retrying" | "refunded" | "failed";
  stripe_account_id: string;
  stripe_payment_intent: string;
  stripe_refund_id: string | null;
  idempotency_key: string;
}

/**
 * Send a captured top-up that could not be credited back on the charge it
 * came from, on the restaurant's connected account. Idempotent: a refund
 * already created is read again, a new one is created under the obligation's
 * own key, so a retry never refunds twice. True once Stripe says succeeded.
 */
export async function sendSaldoRefund(db: SaldoDb, client: Stripe, restaurantId: string, obligationId: string): Promise<boolean> {
  const { data, error } = await db.from("saldo_refund_obligations")
    .select("id, funding_id, amount_cents, status, stripe_account_id, stripe_payment_intent, stripe_refund_id, idempotency_key")
    .eq("restaurant_id", restaurantId).eq("id", obligationId).maybeSingle<Obligation>();
  if (error || !data) throw new Error(`Could not read the saldo refund obligation: ${error?.message ?? "missing"}`);
  if (data.status !== "due") return data.status === "refunded";
  const options = { stripeAccount: data.stripe_account_id };
  const refund = data.stripe_refund_id
    ? await client.refunds.retrieve(data.stripe_refund_id, options)
    : await client.refunds.create({
      payment_intent: data.stripe_payment_intent, amount: Number(data.amount_cents),
      metadata: { saldo_refund_obligation: data.id, saldo_funding: data.funding_id },
    }, { ...options, idempotencyKey: data.idempotency_key });
  const finished = await finishRefundObligation(db, restaurantId, data.id,
    { id: refund.id, status: refund.status, amount: refund.amount });
  if (!finished.ok) throw new Error(`Could not record the saldo refund: ${finished.refusal ?? finished.error}`);
  return finished.data.status === "refunded";
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FAILED = new Set(["failed", "canceled"]);

/** The obligation a Stripe refund was sent for, from the metadata sendSaldoRefund set on it. */
export function saldoRefundObligationId(refund: Pick<Stripe.Refund, "metadata">): string | null {
  const id = refund.metadata?.saldo_refund_obligation;
  return typeof id === "string" && UUID.test(id) ? id : null;
}

/**
 * A saldo refund Stripe reports failed or canceled, from a signed Connect
 * event: the obligation is failed again, even one already settled, so the
 * money shows as owed and is counted for review. A refund that does not match
 * its obligation (account, mode, id, amount) is logged and left alone; a
 * database error throws so Stripe sends the event again.
 */
export async function failSaldoRefund(db: SaldoDb, refund: Stripe.Refund, account: string | undefined,
  livemode: boolean): Promise<void> {
  const obligationId = saldoRefundObligationId(refund);
  if (!obligationId || !account || !FAILED.has(refund.status ?? "")) return;
  const { data, error } = await db.from("saldo_refund_obligations").select("restaurant_id")
    .eq("id", obligationId).eq("stripe_account_id", account).maybeSingle<{ restaurant_id: string }>();
  if (error) throw new Error(`Could not read the saldo refund obligation: ${error.message}`);
  if (!data) {
    console.warn("Saldo refund failure for an unknown obligation", { obligationId, account });
    return;
  }
  const failed = await failRefundObligation(db, data.restaurant_id, obligationId,
    { id: refund.id, amount: refund.amount, stripeAccount: account, livemode });
  if (failed.ok) return;
  if (failed.refusal) {
    console.warn("Saldo refund failure does not match its obligation", { obligationId, refusal: failed.refusal });
    return;
  }
  throw new Error(`Could not record the failed saldo refund: ${failed.error}`);
}
