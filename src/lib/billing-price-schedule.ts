import type Stripe from "stripe";
import type { BillingOperation } from "@/lib/billing-operation";
import { BillingError } from "@/lib/billing-operation";
import { stripeObjectId } from "@/lib/subscription-coverage";
import type { createAdminClient } from "@/lib/supabase/admin";

export interface PriceMoveKey { change_id: string; restaurant_id: string }
export interface ScheduleAttempt { id: string; subscription: string; started: number }
type Db = ReturnType<typeof createAdminClient>;

export async function savePriceMove(db: Db, key: PriceMoveKey, fields: object) {
  const { error } = await db.from("plan_price_notices").update(fields)
    .eq("change_id", key.change_id).eq("restaurant_id", key.restaurant_id);
  if (error) throw new Error("price move record unavailable");
}

/** An attached schedule can be released by a tier change only when our queue
 * identifies it. An operator's separate Stripe schedule needs review. */
export async function detachPriceMove(
  db: Db, client: Stripe, operation: BillingOperation, restaurant: string, sub: Stripe.Subscription,
) {
  const schedule = stripeObjectId(sub.schedule);
  if (!schedule) return;
  const { data, error } = await db.from("plan_price_notices").select("change_id")
    .eq("restaurant_id", restaurant).eq("stripe_schedule_id", schedule).maybeSingle();
  if (error) throw new Error("price move lookup unavailable");
  if (!data) throw new BillingError("apiErr.billingConflict");
  // Leave the row recoverable if Stripe releases it but the tier charge fails.
  await savePriceMove(db, { change_id: data.change_id, restaurant_id: restaurant }, { moves_at: null });
  await operation.write(() => client.subscriptionSchedules.release(schedule));
}
