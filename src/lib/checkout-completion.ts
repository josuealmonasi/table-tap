import type Stripe from "stripe";
import { unpackOrderIds } from "@/lib/stripe-limits";

/** The only no-cost checkout we fulfill is a single freshly placed order. */
export function completedNoCostOrder(session: Stripe.Checkout.Session): string | null {
  const meta = session.metadata;
  if (session.status !== "complete"
    || (session.payment_status !== "no_payment_required" && session.payment_status !== "paid")
    || session.amount_total !== 0 || session.payment_intent !== null || !meta?.order_id
    || meta.account_checkout || meta.split_id || meta.split_model || unpackOrderIds(meta).length) return null;
  return meta.order_id;
}
