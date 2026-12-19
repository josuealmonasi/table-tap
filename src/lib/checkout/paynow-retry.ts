import { NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { createAdminClient } from "@/lib/supabase/admin";
import { readCardSession } from "@/lib/checkout/card-session";
import { samePickupContact, type PickupContact } from "@/lib/checkout/pickup";

interface PayNowRetry {
  restaurantId: string;
  ref: string;
  scope: string;
  stripeAccount: string | null;
  /** A pickup's retry must name the same person; the scope deliberately does not. */
  pickup?: PickupContact | null;
}

/** Resume before taking stock or a coupon: the first order already owns them. */
export async function resumePayNowCheckout(p: PayNowRetry): Promise<NextResponse | null> {
  const db = createAdminClient();
  const { data: order, error } = await db.from("orders")
    .select("id, request_scope, status, stripe_session_id, session_id")
    .eq("restaurant_id", p.restaurantId).eq("request_ref", p.ref).maybeSingle();
  if (error) throw new Error(`Could not read checkout retry: ${error.message}`);
  if (!order) return null;
  if (order.request_scope !== p.scope || order.status !== "pending_payment" || !p.stripeAccount) {
    return await apiError("apiErr.retryConflict", 409);
  }
  // Written with the order in one transaction, so a pickup always has it.
  if (p.pickup) {
    const { data: saved, error: contactError } = await db.from("order_pickup_private")
      .select("customer_name, email, phone").eq("restaurant_id", p.restaurantId).eq("order_id", order.id).maybeSingle();
    if (contactError) throw new Error(`Could not read pickup retry: ${contactError.message}`);
    if (!saved || !samePickupContact({ name: saved.customer_name, email: saved.email, phone: saved.phone }, p.pickup)) {
      return await apiError("apiErr.retryConflict", 409);
    }
  }
  // The winner may still be opening Stripe. Taking another reservation here
  // would sell the same meal twice while its first page is on the way.
  let sessionId = order.stripe_session_id;
  if (!sessionId) {
    const { data: attempt, error: readError } = await db.from("diner_checkouts")
      .select("stripe_session_id, stripe_account_id").eq("id", order.id).eq("restaurant_id", p.restaurantId)
      .eq("status", "open").maybeSingle();
    if (readError) throw new Error(`Could not read checkout opening: ${readError.message}`);
    if (attempt?.stripe_account_id === p.stripeAccount) sessionId = attempt.stripe_session_id;
  }
  if (!sessionId) return await apiError("apiErr.checkoutOpening", 409);
  const session = await readCardSession(sessionId, p.stripeAccount);
  // Expiry deletes the unpaid order and frees its reference. Until that has
  // happened, a new page could race the return of its stock and coupon.
  if (session.status !== "open") return await apiError("apiErr.retryConflict", 409);
  return NextResponse.json({ url: session.url, orderId: order.id, sessionId: order.session_id });
}
