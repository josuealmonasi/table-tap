import { invalidatePublicMenu } from "@/lib/public-menu-cache";
import { stripe } from "@/lib/stripe";
import { subscriptionPlan, UnmappedSubscriptionPriceError } from "@/lib/subscription-price";
import { FOUNDING_SLOTS } from "@/lib/founding";
import { createAdminClient } from "@/lib/supabase/admin";
import { subscriptionOutcome, type BillingOutcome } from "@/lib/billing";
import type Stripe from "stripe";
import { PERIOD_GRACE_MS, stripeObjectId, subscriptionCoverage } from "@/lib/subscription-coverage";
import type { PlanName } from "@/lib/plan";
import { intervalPrice, priceInterval } from "@/lib/plan-interval";

/**
 * What a subscription event means for the restaurant paying it.
 *
 * This is the PLATFORM side of the money. A restaurant's subscription is
 * charged on our own Stripe account, so its events arrive on our own endpoint —
 * unlike a diner's food, which is a direct charge on the restaurant's account
 * and arrives on the connected one. Two accounts, two streams, two routes.
 *
 * SERVER-ONLY: every write is made with the secret key.
 */

/**
 * Writes a subscription's state onto the restaurant that owns it.
 *
 * Checkout metadata identifies the restaurant; the actual subscription Price
 * identifies its tier through our server-owned registry. A portal or operator
 * can change the Price without updating the older subscription metadata.
 *
 * `deleted` events arrive with status `canceled`, which the mapping already
 * turns into a free customer rather than a locked one.
 */
export async function applySubscription(
  sub: Stripe.Subscription, database?: ReturnType<typeof createAdminClient>, client = stripe,
  expectedSubscriptionId?: string | null,
): Promise<void> {
  const restaurantId = sub.metadata?.restaurant_id;
  if (!restaurantId) {
    console.error("subscription without our metadata", sub.id);
    return;
  }

  const db = database ?? createAdminClient();
  // Events can arrive in any order. Read Stripe's current object after the
  // local revision, and only store it while that revision still matches.
  for (let attempt = 0; attempt < 3; attempt++) {
    const { data: current, error: readError } = await db.from("restaurants")
      .select("stripe_subscription_id, stripe_customer_id, subscription_sync_revision, tier_assignment_id, plan, plan_status, closing_at")
      .eq("id", restaurantId).maybeSingle();
    if (readError) throw new Error(`Subscription lookup failed: ${readError.message}`);
    if (!current) return;
    // A scheduled snapshot is not a new checkout. If an admin unlinked or
    // replaced it, recovering that old snapshot must not undo their move.
    if (expectedSubscriptionId !== undefined && current.stripe_subscription_id !== expectedSubscriptionId) return;
    const latest = await client.subscriptions.retrieve(sub.id);
    if (latest.metadata?.restaurant_id !== restaurantId) {
      throw new Error(`Subscription ${latest.id} has inconsistent metadata`);
    }
    const customer = stripeObjectId(latest.customer);
    if (!customer || customer !== current.stripe_customer_id) {
      console.error("Subscription billing customer mismatch", latest.id, restaurantId);
      return;
    }
    const ended = isEnded(latest);
    const linked = current.stripe_subscription_id === latest.id;
    if (current.stripe_subscription_id && !linked) {
      const active = await client.subscriptions.retrieve(current.stripe_subscription_id);
      // A late cancellation from the previous subscription must not replace
      // the newer contract. Equal creation seconds keep the active contract;
      // two live contracts need review rather than silently forgetting one.
      if (!isEnded(active)) {
        if (ended) return;
        throw new Error(`Restaurant ${restaurantId} already has a live subscription ${active.id}; reconcile ${latest.id}`);
      }
      if (active.created > latest.created) return;
    }
    // Unlinked contracts only change the plan once active or trialing. A
    // terminal event still advances the revision so any competing activation
    // must reread Stripe, without resetting a plan an admin assigned.
    // A Checkout opened for an admin's tier assignment carries its id. Once
    // that assignment was ended or replaced, a page left open must not bring
    // the paid tier back (review bl26, finding 5): the contract stays unlinked
    // in Stripe for the platform team to cancel or refund.
    const assignment = latest.metadata?.tier_assignment_id;
    const staleAssignment = !linked && typeof assignment === "string" && assignment !== "" && assignment !== current.tier_assignment_id;
    if (staleAssignment) console.error("Subscription from an ended tier assignment left unlinked", latest.id, restaurantId);
    const item = latest.items?.data?.[0];
    const canSync = !staleAssignment && (linked || (!current.closing_at
      && (latest.status === "active" || latest.status === "trialing")));
    let outcome = canSync ? await resolveOutcome(latest, db) : null;
    let periodEnd: number | undefined = latest.status === "trialing" && latest.trial_end
      ? latest.trial_end : item?.current_period_end;
    if (outcome && (outcome.status !== "locked" || !linked) && (latest.status === "active" || latest.status === "past_due")) {
      const now = Date.now();
      const { paidThrough, recurringThrough } = await subscriptionCoverage(client, latest, now / 1000);
      periodEnd = paidThrough || undefined;
      if (paidThrough * 1000 <= now) {
        const sameTier = linked && current.plan === outcome.plan && current.plan_status !== "locked";
        const inGrace = recurringThrough > 0 && recurringThrough * 1000 + PERIOD_GRACE_MS > now;
        if (sameTier && inGrace && outcome.status !== "locked") {
          // At a period boundary Stripe reports the new period while its
          // invoice is still a draft for about an hour. That is a renewal in
          // progress, not a failed payment.
          if (latest.status === "past_due" || !await renewalPending(client, latest)) outcome.status = "past_due";
          periodEnd = recurringThrough;
        } else {
          // A renewal can settle after we listed paid invoices. Read it again
          // before locking, and require coverage from its recurring line.
          const ref = latest.latest_invoice;
          const invoiceId = typeof ref === "string" ? ref : ref?.id;
          let refreshedPaidThrough = 0;
          if (linked && recurringThrough > 0 && !inGrace && invoiceId) {
            try {
              const renewal = await client.invoices.retrieve(invoiceId);
              if (renewal.status === "paid") {
                const refreshed = await subscriptionCoverage(client, latest, now / 1000, renewal);
                refreshedPaidThrough = refreshed.paidThrough;
              }
            } catch (error) {
              console.error("Subscription renewal recheck failed", latest.id, invoiceId, error);
              throw error;
            }
          }
          if (refreshedPaidThrough * 1000 > now) {
            outcome.status = "active";
            periodEnd = refreshedPaidThrough;
          } else {
            outcome = linked ? { plan: current.plan, status: "locked" } : null;
          }
        }
      }
    }
    if (outcome?.status === "active" && !ended) await claimFounder(db, latest, outcome.plan);
    const endsAt = latest.cancel_at ?? (latest.cancel_at_period_end ? item?.current_period_end : null);
    const charged = item?.price?.unit_amount;
    const { data: updated, error } = await db.from("restaurants").update({
      subscription_sync_revision: current.subscription_sync_revision + 1,
      ...(outcome ? {
        plan: outcome.plan,
        plan_status: outcome.status,
        stripe_subscription_id: latest.id,
        subscribed_price: !ended && typeof charged === "number" ? charged / 100 : null,
        subscribed_interval: !ended && typeof charged === "number" ? priceInterval(item?.price?.recurring) ?? "month" : null,
        plan_ends_at: !ended && endsAt ? new Date(endsAt * 1000).toISOString() : null,
        // The paid period, renewing or not: recovery re-reads Stripe once it
        // has passed, in case the renewal or the cancellation never arrived.
        plan_period_ends_at: !ended && periodEnd ? new Date(periodEnd * 1000).toISOString() : null,
        trial_ends_at: null,
      } : {}),
    }).eq("id", restaurantId)
      .eq("subscription_sync_revision", current.subscription_sync_revision)
      .eq("stripe_customer_id", customer).select("id");
    if (error) throw new Error(`Subscription update failed: ${error.message}`);
    if (updated?.length) { invalidatePublicMenu(restaurantId); return; }
  }
  throw new Error(`Subscription ${sub.id} changed during synchronization; retry required`);
}

/**
 * Is the latest invoice a renewal Stripe has not tried to charge yet?
 * Any attempt, or a void or uncollectible invoice, means the renewal failed.
 * An unreadable or missing invoice is treated as failed.
 */
async function renewalPending(client: Stripe, sub: Stripe.Subscription): Promise<boolean> {
  const ref = sub.latest_invoice;
  if (!ref) return false;
  const invoice = typeof ref === "string" ? await client.invoices.retrieve(ref) : ref;
  return (invoice.status === "draft" || invoice.status === "open") && !invoice.attempt_count;
}

function isEnded(sub: Stripe.Subscription): boolean {
  return sub.status === "canceled" || sub.status === "incomplete_expired";
}

async function resolveOutcome(
  sub: Stripe.Subscription, db: ReturnType<typeof createAdminClient>,
): Promise<BillingOutcome | null> {
  // Stripe's nonpayment lock and terminal states apply even if the Price
  // registry is unavailable.
  const outcome = subscriptionOutcome(sub.status, "carta");
  if (!outcome || outcome.status === "locked" || isEnded(sub)) return outcome;
  try {
    return { ...outcome, plan: await subscriptionPlan(sub, db) };
  } catch (error) {
    if (!(error instanceof UnmappedSubscriptionPriceError)) throw error;
    // A paying restaurant is now locked: this needs a person, not a warning.
    // Register the Price (scripts/register-subscription-prices.mjs prints the
    // SQL) and the next recovery run restores the tier.
    console.error("Subscription locked to Carta: unregistered Price", sub.id, error.message);
    return { plan: "carta", status: "locked" };
  }
}

async function claimFounder(
  db: ReturnType<typeof createAdminClient>, sub: Stripe.Subscription, plan: PlanName,
): Promise<void> {
  const restaurantId = sub.metadata.restaurant_id;
  // The founding place is taken on subscribing, not on signing up: if signup
  // counted, free registrations would eat the places without anyone ever
  // having paid. If they are already a founder they keep their number.
  const { data: number, error: claimError } = await db.rpc("claim_founding_price", {
    p_restaurant: restaurantId,
    p_limit: FOUNDING_SLOTS,
  });
  if (claimError) throw new Error(`Founding claim failed: ${claimError.message}`);

  // Two restaurants subscribing in the same second can both see the founding
  // price with room for only one. Whoever was already charged that price is
  // honoured: charging a founder's price and not making them one would be
  // keeping their money under a promise we never meant to keep.
  if (number === null && (await paidFoundingPrice(db, sub, plan))) {
    const { error } = await db.rpc("claim_founding_price", {
      p_restaurant: restaurantId,
      p_limit: FOUNDING_SLOTS + 25,
    });
    if (error) throw new Error(`Founding claim failed: ${error.message}`);
  }
}

/**
 * Was this subscription charged the founding price?
 *
 * Compared against the plan's base price, which is exactly the one only
 * founders pay once the places have run out.
 */
async function paidFoundingPrice(
  db: ReturnType<typeof createAdminClient>,
  sub: Stripe.Subscription,
  plan: string,
): Promise<boolean> {
  const price = sub.items?.data?.[0]?.price;
  const charged = price?.unit_amount;
  if (typeof charged !== "number") return false;
  const { data, error } = await db
    .from("plan_limits")
    .select("monthly_price")
    .eq("plan", plan)
    .maybeSingle();
  if (error) throw new Error(`Founding price lookup failed: ${error.message}`);
  const founding = (data as { monthly_price: number } | null)?.monthly_price;
  const interval = priceInterval(price?.recurring) ?? "month";
  return typeof founding === "number" && Math.round(intervalPrice(founding, interval) * 100) === charged;
}
