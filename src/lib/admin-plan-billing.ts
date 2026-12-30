import type Stripe from "stripe";
import type { createAdminClient } from "@/lib/supabase/admin";
import { BillingError, withRestaurantBilling, type BillingOperation } from "@/lib/billing-operation";
import { billingPages, finishedSubscription, restaurantBilling } from "@/lib/billing-state";
import { moveRestaurantPlan } from "@/lib/admin-plan";
import { applySubscription } from "@/lib/subscription-sync";
import { stripeObjectId } from "@/lib/subscription-coverage";
import { logEvent } from "@/lib/activity-log";
import { logDetail } from "@/lib/log-detail";
import { invalidatePublicMenu } from "@/lib/public-menu-cache";

type Db = ReturnType<typeof createAdminClient>;
const stripeWrite = { timeout: 30000, maxNetworkRetries: 1 };

async function voidOpenInvoices(client: Stripe, operation: BillingOperation, subscription: string): Promise<void> {
  const invoices = await billingPages(async starting_after => {
    const page = await client.invoices.list({ subscription, status: "open", limit: 100, starting_after });
    return { has_more: page.has_more, data: page.data.map(invoice => {
      if (!invoice.id) throw new Error(`Open invoice for ${subscription} has no ID`);
      return { id: invoice.id };
    }) };
  });
  for (const { id } of invoices) {
    try {
      await operation.write(() => client.invoices.voidInvoice(id, {}, {
        ...stripeWrite, idempotencyKey: `admin-void-${operation.token}-${id}`,
      }));
    } catch (error) {
      // Stripe may have collected or voided the invoice after it was listed.
      if (!(error instanceof Error) || (error as { statusCode?: number }).statusCode !== 400) throw error;
      const current = await client.invoices.retrieve(id);
      if (current.status !== "paid" && current.status !== "void") throw error;
    }
  }
}

export async function assignComplimentaryPlan(
  db: Db, input: { restaurantId: string; plan: string; billing: "free" | "test" },
  adminEmail: string, client: Stripe, extendUntil?: string,
) {
  const { restaurantId, plan, billing } = input;
  return await withRestaurantBilling(db, restaurantId, async operation => {
    let state = await restaurantBilling(db, restaurantId);
    if (!state.exists) throw new BillingError("apiErr.restaurantNotFound", 404);
    // Validate the requested tier before touching Stripe.
    const { data: tier, error } = await db.from("plan_limits").select("plan").eq("plan", plan).maybeSingle();
    if (error) throw new Error(`Plan lookup failed: ${error.message}`);
    if (!tier) throw new BillingError("apiErr.planUnknown", 400);
    await operation.record(state.snapshot);
    for (const session of state.sessions) {
      await operation.write(() => client.checkout.sessions.expire(session.id, {}, stripeWrite));
    }
    if (state.sessions.length) state = await restaurantBilling(db, restaurantId);
    if (state.sessions.length) throw new BillingError("apiErr.billingConflict");
    const subscriptions = state.linkedSubscription ? [...state.live, state.linkedSubscription] : state.live;
    for (const sub of subscriptions) {
      if ((sub.metadata?.restaurant_id && sub.metadata.restaurant_id !== restaurantId)
        || stripeObjectId(sub.customer) !== state.restaurant.stripe_customer_id) {
        throw new BillingError("apiErr.billingConflict");
      }
    }
    // Remember the exact contracts before canceling them. A retry still has to
    // void their open invoices after Stripe has stopped listing them as live.
    const cancellations = [...new Set([...state.adminPlanCancellations, ...state.live.map(sub => sub.id)])];
    if (cancellations.length) await operation.record({ ...state.snapshot, admin_plan_cancellations: cancellations });
    for (const sub of state.live) {
      const canceled = await operation.write(() => client.subscriptions.cancel(sub.id, {
        prorate: false, invoice_now: false,
      }, stripeWrite));
      if (!finishedSubscription(canceled.status)) throw new Error(`Billing cancellation unconfirmed: ${sub.id}`);
    }
    const invoiceSubscriptions = new Set(cancellations);
    if (state.linkedSubscription) invoiceSubscriptions.add(state.linkedSubscription.id);
    for (const id of invoiceSubscriptions) await voidOpenInvoices(client, operation, id);
    const moved = await operation.write(() => moveRestaurantPlan(db, restaurantId, plan, adminEmail, client, { billing, endsAt: extendUntil }));
    if (!moved.ok) {
      if (cancellations.length) throw new Error(`Plan assignment failed after canceling Stripe billing: ${moved.error}`);
      return moved;
    }
    if (cancellations.length) await operation.record({ admin_plan_cancellations: [] });
    let seatReleased = false;
    if (billing === "test") {
      const { data, error } = await db.from("restaurants").update({ founding_number: null })
        .eq("id", restaurantId).not("founding_number", "is", null).is("stripe_subscription_id", null).select("id");
      if (error) console.error("admin founding place release failed", restaurantId, error.message);
      else seatReleased = Boolean(data?.length);
    }
    return { ...moved, billing, seatReleased, ...(cancellations.length ? { canceledSubscriptions: cancellations } : {}) };
  });
}

export async function extendStripePlan(
  db: Db, client: Stripe, operation: BillingOperation, subscription: Stripe.Subscription,
  restaurant: { plan_status: string; stripe_customer_id: string | null }, extendUntil: string,
  priceChange: Stripe.SubscriptionUpdateParams = {},
): Promise<void> {
  if (!restaurant.stripe_customer_id || stripeObjectId(subscription.customer) !== restaurant.stripe_customer_id) {
    throw new BillingError("apiErr.billingConflict");
  }
  if (subscription.cancel_at_period_end || subscription.cancel_at) throw new BillingError("apiErr.tierCancelScheduled");
  if (["locked", "past_due"].includes(restaurant.plan_status) || ["past_due", "unpaid"].includes(subscription.status)) {
    await voidOpenInvoices(client, operation, subscription.id);
  }
  const trialEnd = Date.parse(extendUntil) / 1000;
  const updated = await operation.write(() => client.subscriptions.update(subscription.id, {
    ...priceChange, trial_end: trialEnd, proration_behavior: "none",
  }, { ...stripeWrite, idempotencyKey: `admin-tier-${operation.token}` }));
  await applySubscription(updated, db, client);
  if (updated.status !== "trialing" || updated.trial_end !== trialEnd) {
    throw new Error(`Stripe did not confirm the requested trial for ${subscription.id}`);
  }
}

export async function extendLocalPlan(
  db: Db, restaurantId: string, restaurant: { plan: string; plan_status: string; subscription_sync_revision: number },
  until: string, adminEmail: string,
): Promise<void> {
  // Carta is free and never ends: there is nothing to extend.
  if (restaurant.plan === "carta") throw new BillingError("apiErr.tierCartaIsFree", 400);
  // Without Stripe the only enforced end date is the app's own trial: after
  // it, readPlan and the database drop the restaurant to Carta. plan_ends_at
  // is read by nothing for an unsubscribed restaurant, so it would never end.
  const { data, error } = await db.from("restaurants").update({
    plan_status: "trialing",
    trial_ends_at: until,
    plan_ends_at: null,
    stripe_subscription_id: null,
    subscribed_price: null,
    subscribed_interval: null,
    plan_period_ends_at: null,
    subscription_sync_revision: restaurant.subscription_sync_revision + 1,
  }).eq("id", restaurantId).eq("subscription_sync_revision", restaurant.subscription_sync_revision).select("id");
  if (error) throw new Error(`Plan extension failed: ${error.message}`);
  if (!data?.length) throw new BillingError("apiErr.planChangedMeanwhile");
  invalidatePublicMenu(restaurantId);
  await logEvent({
    restaurantId, actor: adminEmail, entity: "settings", action: "updated",
    detail: logDetail({ by: "platform_admin", extend_until: until }),
  });
}
