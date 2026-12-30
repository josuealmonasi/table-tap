import { randomUUID } from "node:crypto";
import { withRestaurantBilling } from "@/lib/billing-operation";
import { savePriceMove, type PriceMoveKey, type ScheduleAttempt } from "@/lib/billing-price-schedule";
import { stripeObjectId } from "@/lib/subscription-coverage";
import { registerSubscriptionPrice, subscriptionPlan } from "@/lib/subscription-price";
import type { PlanName } from "@/lib/plan";
import { intervalPrice, priceInterval, type BillingInterval } from "@/lib/plan-interval";
import { runBatch, type PendingItem, type RecoveryContext, type Snapshot } from "./job";

/** An owner is told at least this long before the new price is billed. */
export const NOTICE_DAYS = 30;

/**
 * The renewal the new price starts at: the first period end on or after
 * `notBefore`, stepping one billing interval at a time from the current one. Stripe bills
 * the new phase exactly there, so nothing depends on when this job runs.
 */
export function moveBoundary(periodEndSeconds: number, notBefore: Date, interval: BillingInterval): number {
  const boundary = new Date(periodEndSeconds * 1000);
  while (boundary.getTime() < notBefore.getTime()) {
    if (interval === "year") boundary.setUTCFullYear(boundary.getUTCFullYear() + 1);
    else boundary.setUTCMonth(boundary.getUTCMonth() + 1);
  }
  return Math.floor(boundary.getTime() / 1000);
}

interface Move extends PendingItem, PriceMoveKey {
  sent_at: string;
  plan_price_changes: { plan: string; new_monthly_price: number; effective_at: string };
}

/**
 * Moves each notified subscriber to the new price through a Stripe
 * subscription schedule: phase one keeps today's price until the boundary,
 * phase two bills the new price from then, with no proration. Only after the
 * notice was SENT, and never sooner than NOTICE_DAYS after it: nobody pays a
 * price they were not told about a month ahead. Founders have no notice row,
 * and are rechecked before scheduling.
 */
export async function recoverPriceMoves(context: RecoveryContext) {
  const { db, client } = context;
  return runBatch("price moves", context, async (limit, offset = 0) => {
    const result = await db.from("plan_price_notices")
      .select("change_id, restaurant_id, created_at, sent_at, plan_price_changes!inner(plan, new_monthly_price, effective_at), restaurants!inner(stripe_subscription_id)", { count: "exact" })
      .not("sent_at", "is", null).is("moves_at", null).is("move_skipped", null)
      .not("restaurants.stripe_subscription_id", "is", null)
      .order("created_at").order("change_id").order("restaurant_id").range(offset, offset + limit - 1).returns<Move[]>();
    return result as Snapshot<Move>;
  }, row => withRestaurantBilling(db, row.restaurant_id, async operation => {
    const { data: restaurant, error } = await db.from("restaurants")
      .select("stripe_subscription_id, stripe_customer_id, founding_number, closing_at")
      .eq("id", row.restaurant_id).maybeSingle();
    if (error) throw new Error("price move restaurant unavailable");
    if (!restaurant?.stripe_subscription_id || restaurant.closing_at) return false;

    const { data: current, error: queueError } = await db.from("plan_price_notices")
      .select("stripe_schedule_id, move_attempt, moves_at, move_skipped")
      .eq("change_id", row.change_id).eq("restaurant_id", row.restaurant_id).maybeSingle();
    if (queueError) throw new Error("price move state unavailable");
    if (!current || current.moves_at || current.move_skipped) return true;

    const skip = async (reason: string) => {
      await savePriceMove(db, row, { move_skipped: reason });
      return true;
    };
    if (restaurant.founding_number != null) return await skip("founder");
    const sub = await client.subscriptions.retrieve(restaurant.stripe_subscription_id);
    if (sub.metadata?.restaurant_id !== row.restaurant_id || stripeObjectId(sub.customer) !== restaurant.stripe_customer_id) {
      throw new Error("price move billing customer mismatch");
    }
    const item = sub.items.data.length === 1 ? sub.items.data[0] : null;
    if (sub.cancel_at_period_end || sub.cancel_at) return await skip("cancels");
    const interval = priceInterval(item?.price.recurring);
    if (!item || !interval || item.price.currency !== "mxn") {
      return await skip("not_monthly");
    }
    const change = row.plan_price_changes;
    if (await subscriptionPlan(sub, db) !== change.plan) return await skip("tier_changed");
    // A pending update can still change the tier when its invoice is paid.
    if (!["active", "trialing"].includes(sub.status) || sub.pending_update) throw new Error("subscription not in good standing");

    const attached = stripeObjectId(sub.schedule);
    let attempt = current.move_attempt as ScheduleAttempt | null;
    if (attached && attached !== current.stripe_schedule_id && !attempt) return await skip("has_schedule");
    if (attached && attached === current.stripe_schedule_id && !attempt) {
      // A legacy schedule ID was saved only after its phases were configured.
      const schedule = await client.subscriptionSchedules.retrieve(attached);
      const boundary = schedule.phases[1]?.start_date;
      if (!boundary) throw new Error("legacy price move needs reconciliation");
      await savePriceMove(db, row, { moves_at: new Date(boundary * 1000).toISOString() });
      return true;
    }
    const expiredKey = attempt && Date.now() - attempt.started >= 23 * 3600_000;
    if (!attached && (!attempt || current.stripe_schedule_id || attempt.subscription !== sub.id || expiredKey)) {
      attempt = { id: randomUUID(), subscription: sub.id, started: Date.now() };
      await savePriceMove(db, row, { move_attempt: attempt, stripe_schedule_id: null });
    }
    if (!attempt || attempt.subscription !== sub.id) throw new Error("price move schedule needs reconciliation");

    // from_subscription cannot be combined with schedule metadata at create.
    // Replay its durable key if Stripe attached it before our save completed.
    const savedSchedule = attached && attached === current.stripe_schedule_id;
    if (!savedSchedule && attached && Date.now() - attempt.started >= 23 * 3600_000) {
      throw new Error("price move schedule creation needs reconciliation");
    }
    const schedule = savedSchedule
      ? await client.subscriptionSchedules.retrieve(attached)
      : await operation.write(() => client.subscriptionSchedules.create(
          { from_subscription: sub.id }, { idempotencyKey: `price-move-schedule-${attempt.id}` },
        ));
    if (attached && schedule.id !== attached) throw new Error("price move schedule changed");
    if (!savedSchedule) await savePriceMove(db, row, { stripe_schedule_id: schedule.id });

    // Metadata and phases are saved in the same Stripe write. If only the
    // local acknowledgment was lost, retain the original boundary.
    let boundary = schedule.metadata?.tabletap_price_move === attempt.id ? Number(schedule.metadata.tabletap_move_at) : 0;
    if (!boundary) {
      const notBefore = new Date(Math.max(Date.parse(change.effective_at), Date.parse(row.sent_at) + NOTICE_DAYS * 86_400_000));
      boundary = moveBoundary(item.current_period_end, notBefore, interval);
      const cents = Math.round(intervalPrice(Number(change.new_monthly_price), interval) * 100);
      const product = stripeObjectId(item.price.product);
      if (!product) throw new Error("price move product unavailable");
      const price = await operation.write(() => client.prices.create(
        { currency: "mxn", unit_amount: cents, recurring: { interval }, product },
        { idempotencyKey: `price-move-price-${row.change_id}-${product}-${cents}` },
      ));
      await registerSubscriptionPrice(price.id, change.plan as PlanName);
      const phaseStart = schedule.current_phase?.start_date ?? schedule.phases[0]?.start_date;
      if (!phaseStart || boundary <= phaseStart) throw new Error("price move renewal unavailable");
      await operation.write(() => client.subscriptionSchedules.update(schedule.id, {
        end_behavior: "release", proration_behavior: "none",
        metadata: { tabletap_price_move: attempt.id, tabletap_move_at: String(boundary) },
        phases: [
          { items: [{ price: item.price.id, quantity: 1 }], start_date: phaseStart, end_date: boundary },
          { items: [{ price: price.id, quantity: 1 }], start_date: boundary, proration_behavior: "none" },
        ],
      }));
    }
    await savePriceMove(db, row, { stripe_schedule_id: schedule.id, moves_at: new Date(boundary * 1000).toISOString() });
    return true;
  }), "created_at");
}

interface Change extends PendingItem { id: string; plan: string; new_monthly_price: number }

/**
 * New subscriptions pay the new price from the effective date: the plan's
 * catalogue price changes once, at effective_at. Its configured Stripe Price
 * is cleared so checkout creates one for the new amount (checkoutPrice
 * refuses a configured Price whose amount differs from what the screen shows).
 */
export async function recoverPriceCatalogue(context: RecoveryContext) {
  const { db } = context;
  return runBatch("price catalogue", context, async (limit, offset = 0) => {
    const result = await db.from("plan_price_changes")
      .select("id, created_at, plan, new_monthly_price", { count: "exact" })
      .lte("effective_at", new Date().toISOString()).is("applied_at", null)
      .order("created_at").order("id").range(offset, offset + limit - 1).returns<Change[]>();
    return result as Snapshot<Change>;
  }, async change => {
    const { error } = await db.from("plan_limits")
      .update({ monthly_price: change.new_monthly_price, list_price: change.new_monthly_price, stripe_price_id: null })
      .eq("plan", change.plan);
    if (error) throw new Error("plan catalogue update unavailable");
    const { error: markError } = await db.from("plan_price_changes").update({ applied_at: new Date().toISOString() })
      .eq("id", change.id).is("applied_at", null);
    if (markError) throw new Error("price change record unavailable");
    return true;
  }, "created_at");
}
