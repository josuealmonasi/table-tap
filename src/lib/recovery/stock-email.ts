import { projectStock } from "@/lib/stock-email/projection";
import { readStockEmail } from "@/lib/stock-email/read";
import { dueStockEmailDay, STOCK_EMAIL_AGE_BASIS } from "@/lib/stock-email/schedule";
import { hasTime, type RecoveryContext, type RecoveryResult } from "./job";
import { deliverStockEmail } from "./stock-email-delivery";
import {
  canRetryStockEmailDay, readStockEmailRestaurant, stockEmailEligibility, stockEmailTimezone, stockEmailWork,
  type StockEmailSendWork,
} from "./stock-email-work";

type Db = RecoveryContext["db"];
type Outcome = "sent" | "failed" | "empty";

export async function recoverStockEmails(context: RecoveryContext): Promise<RecoveryResult> {
  const { db } = context;
  const work = await stockEmailWork(db, new Date());
  let done = 0;
  let failed = 0;
  let pending = 0;
  // Rotate who goes first so a slow or large tenant cannot take every run's budget.
  const offset = Math.floor(Math.random() * work.length);
  for (const item of [...work.slice(offset), ...work.slice(0, offset)]) {
    if (!hasTime(context)) { pending++; continue; }
    const { restaurant, day } = item;
    try {
      if (item.kind === "expire") {
        if (await finish(db, restaurant.id, day, item.claimedAt, "failed")) done++;
        continue;
      }
      const outcome = await recoverRestaurant(context, item);
      if (outcome === "failed") { failed++; pending++; }
      else if (outcome) done++;
    } catch (error) {
      failed++;
      pending++;
      console.error("Inventory email recovery failed", restaurant.id, error);
    }
  }
  return { done, failed, pending, oldest_pending_at: null, oldest_pending_age_seconds: null, age_basis: STOCK_EMAIL_AGE_BASIS };
}

async function recoverRestaurant(context: RecoveryContext, work: StockEmailSendWork): Promise<Outcome | null> {
  const { restaurant, eligibility: { settings, limits }, day, retry } = work;
  const { db } = context;
  const now = new Date();
  if (retry ? !canRetryStockEmailDay(restaurant, day, now) : dueStockEmailDay(settings, now, stockEmailTimezone(restaurant)) !== day) {
    return null;
  }
  const { data: claimed, error } = await db.rpc("stock_email_claim_v1", { p_restaurant: restaurant.id, p_day: day });
  if (error) throw new Error("Could not claim inventory email", { cause: error });
  if (!claimed) return null;

  const { data: claim, error: claimError } = await db.from("stock_email_sends").select("claimed_at, attempts")
    .eq("restaurant_id", restaurant.id).eq("send_day", day).eq("status", "sending").single();
  if (claimError) throw new Error("Could not read inventory email claim", { cause: claimError });

  let outcome: Outcome;
  try {
    const stock = await readStockEmail(db, restaurant.id, restaurant.low_stock_threshold, limits, settings, now);
    outcome = settings.scope === "low" && !stock.products.length && !stock.ingredients.length ? "empty"
      : await deliverStockEmail(context, work, {
        products: projectStock(stock.products, day), ingredients: projectStock(stock.ingredients, day),
      }, claim);
    if (outcome === "empty" && !await canFinishEmpty(db, work)) outcome = "failed";
  } catch (error) {
    await finish(db, restaurant.id, day, claim.claimed_at, "failed");
    throw error;
  }
  if (!await finish(db, restaurant.id, day, claim.claimed_at, outcome)) throw new Error("Inventory email claim changed before completion");
  return outcome;
}

async function canFinishEmpty(db: Db, work: StockEmailSendWork): Promise<boolean> {
  const current = await readStockEmailRestaurant(db, work.restaurant.id);
  if (!current) return false;
  const eligible = stockEmailEligibility(current, new Date());
  const { settings, sections } = work.eligibility;
  return Boolean(eligible && eligible.settings.scope === settings.scope &&
    eligible.sections.products === sections.products && eligible.sections.ingredients === sections.ingredients &&
    (settings.scope !== "low" || current.low_stock_threshold === work.restaurant.low_stock_threshold));
}

async function finish(db: Db, restaurantId: string, day: string, claimedAt: string, status: Outcome): Promise<boolean> {
  const { data, error } = await db.from("stock_email_sends").update({ status, finished_at: new Date().toISOString() })
    .eq("restaurant_id", restaurantId).eq("send_day", day).eq("status", "sending").eq("claimed_at", claimedAt)
    .select("send_day").maybeSingle();
  if (error) throw new Error("Could not finish inventory email claim", { cause: error });
  return Boolean(data);
}
