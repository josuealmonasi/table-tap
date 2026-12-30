import type Stripe from "stripe";
import { stripe } from "@/lib/stripe";
import { subscriptionPlan } from "@/lib/subscription-price";
import { applySubscription } from "@/lib/subscription-sync";
import { BillingError, withRestaurantBilling } from "@/lib/billing-operation";
import { restaurantBilling } from "@/lib/billing-state";
import { BILLING_CURRENCY, checkoutPrice } from "@/lib/billing-price";
import type { PlanName } from "@/lib/plan";
import { foundersTaken, allPlans } from "@/lib/plan-server";
import { foundingOpen } from "@/lib/founding";
import { intervalPrice, monthlyOffer, priceInterval, type BillingInterval } from "@/lib/plan-interval";
import { detachPriceMove } from "@/lib/billing-price-schedule";
import { subscriptionCoverage } from "@/lib/subscription-coverage";
import type { createAdminClient } from "@/lib/supabase/admin";
import { assignmentCheckoutExpiry, checkoutAssignment } from "@/lib/billing-assigned";

type CheckoutConsent = { shownCents: unknown; founding: unknown; interval: BillingInterval } | { assignmentId: string };

export async function startRestaurantBilling(
  db: ReturnType<typeof createAdminClient>,
  owner: { restaurantId: string; email: string },
  plan: PlanName, origin: string, consent: CheckoutConsent,
): Promise<{ url: string }> {
  const result = await withRestaurantBilling(db, owner.restaurantId, async operation => {
    const limits = (await allPlans()).find(tier => tier.plan === plan);
    if (!limits) throw new BillingError("apiErr.pickPlan", 400);
    const taken = await foundersTaken();
    const { restaurant, live, sessions, snapshot, exists, own } = await restaurantBilling(db, owner.restaurantId);
    if (!exists) throw new BillingError("apiErr.restaurantNotFound", 404);
    // An emailed link opens the tier by the month; the Plan screen offers both.
    const interval = "interval" in consent ? consent.interval : "month";
    const monthly = monthlyOffer(limits, taken, own);
    if ("shownCents" in consent && (consent.founding !== foundingOpen(taken)
      || consent.shownCents !== Math.round(intervalPrice(monthly, interval) * 100))) {
      throw new BillingError("apiErr.billingPriceChanged");
    }
    await operation.record(snapshot);
    const assignment = await checkoutAssignment(db, owner.restaurantId, limits.plan, live.length, "assignmentId" in consent ? consent.assignmentId : undefined);
    if (assignment && assignmentCheckoutExpiry(assignment.payBy) === null) return null;
    if (!restaurant.stripe_customer_id && snapshot.customers.length === 1) {
      const recovered = snapshot.customers[0];
      const { error } = await operation.write(async () => await db.from("restaurants")
        .update({ stripe_customer_id: recovered }).eq("id", owner.restaurantId));
      if (error) throw new Error(`Billing customer recovery failed: ${error.message}`);
      restaurant.stripe_customer_id = recovered;
    }
    if (live.length > 1) throw new BillingError("apiErr.billingConflict");
    const subscription = live[0];
    if (subscription) {
      if (subscription.metadata.restaurant_id !== owner.restaurantId || subscription.items.data.length !== 1) {
        throw new BillingError("apiErr.billingConflict");
      }
      if (subscription.items.data[0].price.currency !== BILLING_CURRENCY) throw new BillingError("apiErr.billingConflict");
      // First-payment failures and overdue invoices need settling before a
      // tier change. Prorating unpaid time can otherwise give unearned credit.
      const canProrate = subscription.status === "trialing" || (subscription.status === "active"
        && (await subscriptionCoverage(stripe, subscription)).paidThrough * 1000 > Date.now());
      if (!canProrate) {
        const invoiceId = typeof subscription.latest_invoice === "string" ? subscription.latest_invoice : subscription.latest_invoice?.id;
        if (invoiceId) {
          const invoice = await stripe.invoices.retrieve(invoiceId);
          if (invoice.hosted_invoice_url) return { url: invoice.hosted_invoice_url };
        }
        const portal = await operation.write(() => stripe.billingPortal.sessions.create({
          customer: typeof subscription.customer === "string" ? subscription.customer : subscription.customer.id,
          return_url: `${origin}/billing/return`,
        }));
        return { url: portal.url };
      }
      // Old open sessions could create another contract even after this update.
      for (const session of sessions) await operation.write(() => stripe.checkout.sessions.expire(session.id));
      const previousPlan = await subscriptionPlan(subscription, db);
      const previousInterval = priceInterval(subscription.items.data[0].price.recurring) ?? "month";
      if (previousPlan !== limits.plan || previousInterval !== interval) {
        const line = await checkoutPrice(limits, monthly, interval);
        const item: Stripe.SubscriptionUpdateParams.Item = { id: subscription.items.data[0].id, quantity: 1, price: line.price };
        await detachPriceMove(db, stripe, operation, owner.restaurantId, subscription);
        await operation.write(() => stripe.subscriptions.update(subscription.id, {
          items: [item], metadata: { restaurant_id: owner.restaurantId, plan: limits.plan },
          // A declined upgrade leaves both the old price and tier intact.
          payment_behavior: "error_if_incomplete", proration_behavior: "always_invoice",
        }, { timeout: 30000, maxNetworkRetries: 1, idempotencyKey: `billing-change-${operation.token}` }));
        // Same plan, other interval: an announced price change still applies,
        // from the renewal of the interval they are on now.
        if (previousPlan !== limits.plan) {
          const { error } = await db.rpc("supersede_plan_price_moves_v1", {
            p_restaurant: owner.restaurantId, p_plan: previousPlan,
          });
          if (error) throw new Error(`Price move invalidation failed: ${error.message}`);
        }
      }
      await applySubscription(subscription);
      return { url: `${origin}/dashboard?subscribed=1` };
    }
    const line = await checkoutPrice(limits, monthly, interval);
    const [open] = sessions;
    if (sessions.length === 1 && open.url && open.metadata?.plan === limits.plan
      && (open.metadata?.tier_assignment_id || undefined) === assignment?.id
      && (!assignment || open.expires_at <= assignment.payBy)
      && open.currency === BILLING_CURRENCY && line.price) {
      const items = await stripe.checkout.sessions.listLineItems(open.id, { limit: 1 });
      const [item] = items.data;
      if (!items.has_more && item?.quantity === line.quantity && item?.currency === BILLING_CURRENCY
        && item.price?.id === line.price && item.price.recurring) {
        if (assignment && assignmentCheckoutExpiry(assignment.payBy) === null) return null;
        return { url: open.url };
      }
    }
    for (const session of sessions) await operation.write(() => stripe.checkout.sessions.expire(session.id));
    // One customer per restaurant, reused for every later change of plan, so
    // Stripe keeps one billing history rather than one per subscription.
    let customer = (restaurant.stripe_customer_id as string | null) ?? snapshot.customers[0];
    if (!customer) {
      const created = await operation.write(() => stripe.customers.create({
        email: owner.email, name: restaurant.name, metadata: { restaurant_id: owner.restaurantId },
      }, { timeout: 30000, maxNetworkRetries: 1, idempotencyKey: `billing-customer-${owner.restaurantId}` }));
      customer = created.id;
      await operation.record({ customers: [customer] });
    }
    if (customer !== restaurant.stripe_customer_id) {
      const { error } = await operation.write(async () => await db.from("restaurants")
        .update({ stripe_customer_id: customer }).eq("id", owner.restaurantId));
      if (error) throw new Error(`Billing customer save failed: ${error.message}`);
    }
    // The only trusted signal about who bought what: the webhook reads these
    // back rather than believing anything the browser returns with.
    const metadata = {
      restaurant_id: owner.restaurantId, plan: limits.plan,
      ...(assignment && { tier_assignment_id: assignment.id }),
    };
    const session = await operation.write(async () => {
      const expiresAt = assignment ? assignmentCheckoutExpiry(assignment.payBy) : undefined;
      if (expiresAt === null) return null;
      return await stripe.checkout.sessions.create({
        mode: "subscription", customer, line_items: [line], expires_at: expiresAt,
        client_reference_id: owner.restaurantId, subscription_data: { metadata }, metadata,
        success_url: `${origin}/billing/return?session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${origin}/dashboard`,
      }, { timeout: 30000, maxNetworkRetries: 1, idempotencyKey: `billing-checkout-${operation.token}` });
    });
    if (!session) return null;
    await operation.record({ sessions: [session.id] });
    if (!session.url) throw new Error("Billing checkout has no URL");
    return { url: session.url };
  });
  // A local expiry refusal is definitive, including after saving a customer.
  if (!result) throw new BillingError("apiErr.tierPayByTooSoon");
  return result;
}
