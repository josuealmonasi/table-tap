import { NextRequest, NextResponse } from "next/server";
import { actingOwner } from "@/lib/api-guard";
import { siteOrigin } from "@/lib/site-origin";
import { stripe } from "@/lib/stripe";
import { stripeObjectId } from "@/lib/subscription-coverage";
import { applySubscription } from "@/lib/subscription-sync";
import { createAdminClient } from "@/lib/supabase/admin";

export const runtime = "nodejs";

// A return can beat the webhook. Sync before the dashboard reads its plan.
export async function GET(req: NextRequest): Promise<NextResponse> {
  const origin = siteOrigin(req);
  const dashboard = NextResponse.redirect(`${origin}/dashboard`, 303);
  const owner = await actingOwner();
  if (!owner) return dashboard;

  try {
    const db = createAdminClient();
    const { data: restaurant, error } = await db.from("restaurants")
      .select("stripe_customer_id, stripe_subscription_id").eq("id", owner.restaurantId).maybeSingle();
    if (error) throw new Error(`Billing return lookup failed: ${error.message}`);
    if (!restaurant?.stripe_customer_id) return dashboard;

    let subscriptionId = restaurant.stripe_subscription_id;
    const sessionId = req.nextUrl.searchParams.get("session_id");
    if (sessionId !== null) {
      const session = await stripe.checkout.sessions.retrieve(sessionId);
      if (session.mode !== "subscription" || session.status !== "complete" || session.payment_status === "unpaid"
        || session.client_reference_id !== owner.restaurantId
        || stripeObjectId(session.customer) !== restaurant.stripe_customer_id) return dashboard;
      subscriptionId = stripeObjectId(session.subscription) ?? null;
    }
    if (subscriptionId) {
      const subscription = await stripe.subscriptions.retrieve(subscriptionId);
      if (subscription.metadata.restaurant_id === owner.restaurantId) {
        await applySubscription(subscription, db, stripe, restaurant.stripe_subscription_id);
      }
    }
  } catch (error) {
    // Webhooks and recovery can still reconcile a failed return refresh.
    console.error("Billing return refresh failed", error);
  }
  return dashboard;
}
