import { DEFAULT_LOCALE, isLocale } from "@/lib/i18n";
import { sendMail } from "@/lib/mail";
import { DEFAULT_TIME_ZONE } from "@/lib/open-menus";
import { everyRow } from "@/lib/paged";
import { can } from "@/lib/plan";
import { getPlan } from "@/lib/plan-server";
import { stockEmailMail } from "@/lib/stock-email/mail";
import { projectStock } from "@/lib/stock-email/projection";
import { readStockEmail } from "@/lib/stock-email/read";
import { dueStockEmailDay, STOCK_EMAIL_AGE_BASIS } from "@/lib/stock-email/schedule";
import { parseStockEmail, withDefaults } from "@/lib/stock-email/settings";
import { hasTime, type RecoveryContext, type RecoveryResult } from "./job";

interface Restaurant {
  id: string;
  name: string;
  owner_id: string | null;
  timezone: string | null;
  low_stock_threshold: number;
  stock_email: unknown;
}

type Db = RecoveryContext["db"];
type Outcome = "sent" | "failed" | "empty";

export async function recoverStockEmails(context: RecoveryContext): Promise<RecoveryResult> {
  const { db } = context;
  const now = new Date();
  const restaurants = await everyRow<Restaurant>((a, b) => db.from("restaurants")
    .select("id, name, owner_id, timezone, low_stock_threshold, stock_email").contains("stock_email", { enabled: true })
    .order("id").range(a, b),
  "restaurants with inventory email enabled");

  let done = 0;
  let failed = 0;
  let pending = 0;
  // Rotate who goes first so a slow or large tenant cannot take every run's budget.
  const offset = restaurants.length ? Math.floor(Math.random() * restaurants.length) : 0;
  for (const restaurant of [...restaurants.slice(offset), ...restaurants.slice(0, offset)]) {
    try {
      const parsed = parseStockEmail(restaurant.stock_email);
      if (!parsed) continue;
      const settings = withDefaults(parsed);
      const day = dueStockEmailDay(settings, now, restaurant.timezone ?? DEFAULT_TIME_ZONE);
      if (!day) continue;
      if (!hasTime(context)) { pending++; continue; }
      const outcome = await recoverRestaurant(context, restaurant, settings, day, now);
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

async function recoverRestaurant(
  context: RecoveryContext, restaurant: Restaurant, settings: ReturnType<typeof withDefaults>, day: string, now: Date,
): Promise<Outcome | null> {
  const { db } = context;
  const plan = await getPlan(restaurant.id);
  if (!plan || (!can(plan.limits, "inventory") && !can(plan.limits, "costs"))) return null;
  if (!hasTime(context)) return null;
  const { data: claimed, error } = await db.rpc("stock_email_claim_v1", { p_restaurant: restaurant.id, p_day: day });
  if (error) throw new Error("Could not claim inventory email", { cause: error });
  if (!claimed) return null;

  const { data: claim, error: claimError } = await db.from("stock_email_sends").select("claimed_at")
    .eq("restaurant_id", restaurant.id).eq("send_day", day).eq("status", "sending").single();
  if (claimError) throw new Error("Could not read inventory email claim", { cause: claimError });

  let outcome: Outcome;
  try {
    const stock = await readStockEmail(db, restaurant.id, restaurant.low_stock_threshold, plan.limits, settings, now);
    outcome = settings.scope === "low" && !stock.products.length && !stock.ingredients.length ? "empty"
      : await deliver(context, restaurant, day, {
        products: projectStock(stock.products, day), ingredients: projectStock(stock.ingredients, day),
      });
  } catch (error) {
    await finish(db, restaurant.id, day, claim.claimed_at, "failed");
    throw error;
  }
  await finish(db, restaurant.id, day, claim.claimed_at, outcome);
  return outcome;
}

async function finish(db: Db, restaurantId: string, day: string, claimedAt: string, status: Outcome): Promise<void> {
  const { data, error } = await db.from("stock_email_sends").update({ status, finished_at: new Date().toISOString() })
    .eq("restaurant_id", restaurantId).eq("send_day", day).eq("status", "sending").eq("claimed_at", claimedAt)
    .select("send_day").maybeSingle();
  if (error || !data) throw new Error("Could not finish inventory email claim", { cause: error });
}

async function deliver(
  context: RecoveryContext, restaurant: Restaurant, day: string, stock: Parameters<typeof stockEmailMail>[0],
): Promise<Outcome> {
  const { db } = context;
  const { data: recipients, error } = await db.from("stock_email_recipients").select("id, email, stop_token")
    .eq("restaurant_id", restaurant.id).eq("status", "confirmed").order("id");
  if (error) throw new Error("Could not read confirmed inventory email recipients", { cause: error });
  if (!recipients?.length) return "empty";

  const owner = restaurant.owner_id ? await db.auth.admin.getUserById(restaurant.owner_id) : null;
  const savedLocale = owner?.data.user?.user_metadata?.locale;
  const locale = isLocale(savedLocale) ? savedLocale : DEFAULT_LOCALE;
  const origin = process.env.NEXT_PUBLIC_SITE_URL ?? "https://tabletap.shop";
  let failed = false;
  for (const { id, email, stop_token: token } of recipients) {
    // Preserve time to record the claim outcome after the last provider call.
    const remaining = context.deadline - Date.now() - 1500;
    if (remaining <= 0) return "failed";
    const stop = new URL("/stock-email/stop", origin);
    stop.searchParams.set("t", token);
    const oneClick = new URL(`/api${stop.pathname}${stop.search}`, origin);
    const result = await sendMail({
      to: email,
      ...stockEmailMail(stock, { restaurant: restaurant.name, locale, stop: stop.href, oneClick: oneClick.href }),
      idempotencyKey: `stock-email/${restaurant.id}/${day}/${id}`,
      signal: AbortSignal.timeout(Math.min(1500, remaining)),
    });
    // Resend reports this code when the key already sent a different payload.
    // A later retry can project from different stock, but the mailbox is the same.
    if (!result.sent && !("status" in result && result.status === 409 && result.code === "invalid_idempotent_request")) failed = true;
  }
  return failed ? "failed" : "sent";
}
