import { createHash } from "node:crypto";
import { DEFAULT_LOCALE, isLocale } from "@/lib/i18n";
import { sendMail } from "@/lib/mail";
import { stockEmailMail } from "@/lib/stock-email/mail";
import { projectStock } from "@/lib/stock-email/projection";
import { readStockEmail } from "@/lib/stock-email/read";
import { dueStockEmailDay, inStockEmailRetryWindow, previousStockEmailDay, STOCK_EMAIL_AGE_BASIS } from "@/lib/stock-email/schedule";
import { hasTime, type RecoveryContext, type RecoveryResult } from "./job";
import {
  STOCK_RESTAURANT_COLUMNS, stockEmailEligibility, stockEmailTimezone, stockEmailWork,
  type StockEmailWork, type StockRestaurant,
} from "./stock-email-work";

type Db = RecoveryContext["db"];
type Outcome = "sent" | "failed" | "empty";
type SendWork = Extract<StockEmailWork, { kind: "send" }>;
type Stock = Parameters<typeof stockEmailMail>[0];
const FINISH_RESERVE_MS = 1500;

interface Mailbox {
  id: string;
  email: string;
  stop_token: string;
  member_user_id: string | null;
}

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

function canRetryDay(restaurant: StockRestaurant, day: string, now: Date): boolean {
  const timezone = stockEmailTimezone(restaurant);
  return inStockEmailRetryWindow(now, timezone) && day === previousStockEmailDay(now, timezone);
}

async function recoverRestaurant(context: RecoveryContext, work: SendWork): Promise<Outcome | null> {
  const { restaurant, eligibility: { settings, limits }, day, retry } = work;
  const { db } = context;
  const now = new Date();
  if (retry ? !canRetryDay(restaurant, day, now) : dueStockEmailDay(settings, now, stockEmailTimezone(restaurant)) !== day) {
    return null;
  }
  const { data: claimed, error } = await db.rpc("stock_email_claim_v1", { p_restaurant: restaurant.id, p_day: day });
  if (error) throw new Error("Could not claim inventory email", { cause: error });
  if (!claimed) return null;

  const { data: claim, error: claimError } = await db.from("stock_email_sends").select("claimed_at")
    .eq("restaurant_id", restaurant.id).eq("send_day", day).eq("status", "sending").single();
  if (claimError) throw new Error("Could not read inventory email claim", { cause: claimError });

  let outcome: Outcome;
  try {
    const stock = await readStockEmail(db, restaurant.id, restaurant.low_stock_threshold, limits, settings, now);
    outcome = settings.scope === "low" && !stock.products.length && !stock.ingredients.length ? "empty"
      : await deliver(context, work, {
        products: projectStock(stock.products, day), ingredients: projectStock(stock.ingredients, day),
      });
  } catch (error) {
    await finish(db, restaurant.id, day, claim.claimed_at, "failed");
    throw error;
  }
  if (!await finish(db, restaurant.id, day, claim.claimed_at, outcome)) throw new Error("Inventory email claim changed before completion");
  return outcome;
}

async function finish(db: Db, restaurantId: string, day: string, claimedAt: string, status: Outcome): Promise<boolean> {
  const { data, error } = await db.from("stock_email_sends").update({ status, finished_at: new Date().toISOString() })
    .eq("restaurant_id", restaurantId).eq("send_day", day).eq("status", "sending").eq("claimed_at", claimedAt)
    .select("send_day").maybeSingle();
  if (error) throw new Error("Could not finish inventory email claim", { cause: error });
  return Boolean(data);
}

async function deliver(context: RecoveryContext, work: SendWork, stock: Stock): Promise<Outcome> {
  const { db } = context;
  const { restaurant, day } = work;
  const { data: recipients, error } = await db.from("stock_email_recipients")
    .select("id, email, member_user_id").eq("restaurant_id", restaurant.id).eq("status", "confirmed")
    .order("id").returns<Pick<Mailbox, "id" | "email" | "member_user_id">[]>();
  if (error) throw new Error("Could not read confirmed inventory email recipients", { cause: error });
  if (!recipients?.length) return "empty";

  const owner = restaurant.owner_id ? await db.auth.admin.getUserById(restaurant.owner_id) : null;
  const savedLocale = owner?.data.user?.user_metadata?.locale;
  const locale = isLocale(savedLocale) ? savedLocale : DEFAULT_LOCALE;
  const origin = process.env.NEXT_PUBLIC_SITE_URL ?? "https://tabletap.shop";
  let delivered = false;
  let failed = false;
  for (const recipient of recipients) {
    if (context.deadline - Date.now() <= FINISH_RESERVE_MS) return "failed";
    const emailKey = recipient.email.toLowerCase();
    const delivery = { restaurant_id: restaurant.id, send_day: day, email_key: emailKey };
    const { data: accepted, error: lookupError } = await db.from("stock_email_deliveries").select("email_key")
      .match(delivery).maybeSingle();
    if (lookupError) throw new Error("Could not check inventory email delivery", { cause: lookupError });
    if (accepted) { delivered = true; continue; }

    const current = await readCurrentMailbox(db, restaurant.id, recipient);
    if (!current || current.recipient.email.toLowerCase() !== emailKey) continue;
    const now = new Date();
    const eligible = stockEmailEligibility(current.restaurant, now);
    if (!eligible) continue;
    if (dueStockEmailDay(eligible.settings, now, stockEmailTimezone(current.restaurant)) !== day &&
        !canRetryDay(current.restaurant, day, now)) {
      if (work.retry) return "failed";
      continue;
    }

    const { sections, settings } = eligible;
    const original = work.eligibility;
    if (settings.scope !== original.settings.scope ||
        (sections.products && (!original.sections.products ||
          (settings.scope === "low" && current.restaurant.low_stock_threshold !== restaurant.low_stock_threshold))) ||
        (sections.ingredients && !original.sections.ingredients)) return "failed";
    const content = { products: sections.products ? stock.products : [], ingredients: sections.ingredients ? stock.ingredients : [] };
    if (settings.scope === "low" && !content.products.length && !content.ingredients.length) continue;

    const stop = new URL("/stock-email/stop", origin);
    stop.searchParams.set("t", current.recipient.stop_token);
    const oneClick = new URL(`/api${stop.pathname}${stop.search}`, origin);
    const remaining = context.deadline - Date.now() - FINISH_RESERVE_MS;
    if (remaining <= 0) return "failed";
    // Hash the normalized mailbox so even a long or international address fits the provider header.
    const mailboxKey = createHash("sha256").update(emailKey).digest("hex");
    const result = await sendMail({
      to: current.recipient.email,
      ...stockEmailMail(content, { restaurant: current.restaurant.name, locale, stop: stop.href, oneClick: oneClick.href }),
      idempotencyKey: `stock-email/${restaurant.id}/${day}/${mailboxKey}`,
      signal: AbortSignal.timeout(Math.min(1500, remaining)),
    });
    // The same key with a different payload means the provider already used it.
    if (!result.sent && !(result.status === 409 && result.code === "invalid_idempotent_request")) {
      failed = true;
      continue;
    }
    const { error: recordError } = await db.from("stock_email_deliveries")
      .upsert(delivery, { onConflict: "restaurant_id,send_day,email_key", ignoreDuplicates: true });
    if (recordError) throw new Error("Could not record inventory email delivery", { cause: recordError });
    delivered = true;
  }
  return failed ? "failed" : delivered ? "sent" : "empty";
}

async function readCurrentMailbox(db: Db, restaurantId: string, original: Pick<Mailbox, "id" | "member_user_id">) {
  const memberId = original.member_user_id;
  const auth = memberId ? await db.auth.admin.getUserById(memberId) : null;
  if (auth?.error && auth.error.status !== 404) throw new Error("Could not verify inventory email login", { cause: auth.error });
  const user = auth?.data.user;
  if (memberId && (!user?.email_confirmed_at || !user.email)) return null;

  const lookup = db.from("restaurants").select(memberId ? `${STOCK_RESTAURANT_COLUMNS}, staff(user_id)` : STOCK_RESTAURANT_COLUMNS)
    .eq("id", restaurantId);
  const [restaurant, recipient] = await Promise.all([
    (memberId ? lookup.eq("staff.user_id", memberId) : lookup)
      .maybeSingle<StockRestaurant & { staff?: { user_id: string }[] }>(),
    db.from("stock_email_recipients").select("id, email, stop_token, member_user_id")
      .eq("restaurant_id", restaurantId).eq("id", original.id).eq("status", "confirmed").maybeSingle<Mailbox>(),
  ]);
  if (restaurant.error || recipient.error) {
    throw new Error("Could not recheck inventory email delivery", { cause: restaurant.error ?? recipient.error });
  }
  if (!restaurant.data || !recipient.data || recipient.data.member_user_id !== memberId) return null;
  if (memberId && (user?.email?.toLowerCase() !== recipient.data.email.toLowerCase() ||
      (restaurant.data.owner_id !== memberId && !restaurant.data.staff?.some(row => row.user_id === memberId)))) return null;
  return { restaurant: restaurant.data, recipient: recipient.data };
}
