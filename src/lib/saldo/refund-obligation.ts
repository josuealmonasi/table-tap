import type Stripe from "stripe";
import type { SaldoDb } from "./call";
import { finishRefundObligation } from "./loads";

interface Obligation {
  id: string;
  funding_id: string;
  amount_cents: number;
  status: "due" | "refunded" | "failed";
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
