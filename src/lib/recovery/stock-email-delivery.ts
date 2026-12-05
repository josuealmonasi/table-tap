import { createHash } from "node:crypto";
import { DEFAULT_LOCALE, isLocale, type Locale } from "@/lib/i18n";
import { sendMail } from "@/lib/mail";
import { stockEmailMail } from "@/lib/stock-email/mail";
import { dueStockEmailDay } from "@/lib/stock-email/schedule";
import type { RecoveryContext } from "./job";
import {
  canRetryStockEmailDay, readStockEmailRestaurant, stockEmailEligibility, stockEmailTimezone,
  type StockEmailSendWork,
} from "./stock-email-work";

const FINISH_RESERVE_MS = 1500;
const PROVIDER_TIMEOUT_MS = 1500;
const HOUR_MS = 60 * 60_000;
const IDEMPOTENCY_MARGIN_MS = 60_000;

interface Mailbox {
  id: string;
  email: string;
  member_user_id: string | null;
}

interface Report {
  stock: Parameters<typeof stockEmailMail>[0];
  locale: Locale;
  origin: string;
  submissionCutoff: number;
}

function submissionCutoff(work: StockEmailSendWork, claim: { attempts: number; claimed_at: string }): number {
  const firstClaim = claim.attempts === 1 ? claim.claimed_at : claim.attempts === 2 ? work.firstClaimedAt : undefined;
  // A claim precedes submission. After it is overwritten, fall back to the earliest
  // possible midnight for the report date (UTC+14), even if the restaurant changed zones.
  const earliest = firstClaim ? Date.parse(firstClaim) : Date.parse(`${work.day}T00:00:00+14:00`);
  return earliest + 24 * HOUR_MS - IDEMPOTENCY_MARGIN_MS;
}

export async function deliverStockEmail(
  context: RecoveryContext, work: StockEmailSendWork, stock: Report["stock"],
  claim: { attempts: number; claimed_at: string },
): Promise<"sent" | "failed" | "empty"> {
  const { db } = context;
  const { restaurant } = work;
  const { data: recipients, error } = await db.from("stock_email_recipients")
    .select("id, email, member_user_id").eq("restaurant_id", restaurant.id).eq("status", "confirmed")
    .order("id").returns<Mailbox[]>();
  if (error) throw new Error("Could not read confirmed inventory email recipients", { cause: error });
  if (!recipients?.length) return "empty";

  const owner = restaurant.owner_id ? await db.auth.admin.getUserById(restaurant.owner_id) : null;
  const savedLocale = owner?.data.user?.user_metadata?.locale;
  const report = {
    stock, locale: isLocale(savedLocale) ? savedLocale : DEFAULT_LOCALE,
    origin: process.env.NEXT_PUBLIC_SITE_URL ?? "https://tabletap.shop",
    submissionCutoff: submissionCutoff(work, claim),
  };
  let delivered = false;
  let failed = false;
  for (const recipient of recipients) {
    if (context.deadline - Date.now() <= FINISH_RESERVE_MS) return "failed";
    try {
      const outcome = await deliverToMailbox(context, work, report, recipient);
      if (outcome === "defer") return "failed";
      if (outcome === "failed") failed = true;
      if (outcome === "sent") delivered = true;
    } catch (error) {
      failed = true;
      console.error("Inventory email mailbox delivery failed", restaurant.id, recipient.id, error);
    }
  }
  return failed ? "failed" : delivered ? "sent" : "empty";
}

async function deliverToMailbox(
  context: RecoveryContext, work: StockEmailSendWork, report: Report, original: Mailbox,
): Promise<"sent" | "failed" | "skipped" | "defer"> {
  const { db } = context;
  const { restaurant, day } = work;
  const { stock, locale, origin } = report;
  const emailKey = original.email.toLowerCase();
  const delivery = { restaurant_id: restaurant.id, send_day: day, email_key: emailKey };
  const { data: accepted, error: lookupError } = await db.from("stock_email_deliveries").select("email_key")
    .match(delivery).maybeSingle();
  if (lookupError) throw new Error("Could not check inventory email delivery", { cause: lookupError });
  if (accepted) return "sent";

  const memberId = original.member_user_id;
  if (memberId) {
    const auth = await db.auth.admin.getUserById(memberId);
    if (auth.error && auth.error.status !== 404) throw new Error("Could not verify inventory email login", { cause: auth.error });
    const user = auth.data.user;
    if (!user?.email_confirmed_at || user.email?.toLowerCase() !== emailKey) return "skipped";
  }

  const current = await readStockEmailRestaurant(db, restaurant.id, memberId);
  if (!current || (memberId && current.owner_id !== memberId && !current.staff?.some(row => row.user_id === memberId))) return "skipped";
  const now = new Date();
  const eligible = stockEmailEligibility(current, now);
  if (!eligible) return "skipped";
  if (dueStockEmailDay(eligible.settings, now, stockEmailTimezone(current)) !== day &&
      !canRetryStockEmailDay(current, day, now)) return work.retry ? "defer" : "skipped";

  const { sections, settings } = eligible;
  const previous = work.eligibility;
  if (settings.scope !== previous.settings.scope ||
      (sections.products && (!previous.sections.products ||
        (settings.scope === "low" && current.low_stock_threshold !== restaurant.low_stock_threshold))) ||
      (sections.ingredients && !previous.sections.ingredients)) return "defer";
  const content = { products: sections.products ? stock.products : [], ingredients: sections.ingredients ? stock.ingredients : [] };
  if (settings.scope === "low" && !content.products.length && !content.ingredients.length) return "skipped";

  // Keep confirmation as the last awaited read. Use that same row for the send decision and stop link.
  const { data: recipient, error } = await db.from("stock_email_recipients").select("email, stop_token, member_user_id")
    .eq("restaurant_id", restaurant.id).eq("id", original.id).eq("status", "confirmed")
    .maybeSingle<Pick<Mailbox, "email" | "member_user_id"> & { stop_token: string }>();
  if (error) throw new Error("Could not recheck the inventory email recipient", { cause: error });
  if (!recipient || recipient.member_user_id !== memberId || recipient.email.toLowerCase() !== emailKey) return "skipped";

  const stop = new URL("/stock-email/stop", origin);
  stop.searchParams.set("t", recipient.stop_token);
  const oneClick = new URL(`/api${stop.pathname}${stop.search}`, origin);
  const mail = stockEmailMail(content, { restaurant: current.name, locale, stop: stop.href, oneClick: oneClick.href });
  // Hash the normalized mailbox so even a long or international address fits the provider header.
  const mailboxKey = createHash("sha256").update(emailKey).digest("hex");
  const submittingAt = Date.now();
  const remaining = context.deadline - submittingAt - FINISH_RESERVE_MS;
  if (remaining <= 0) return "defer";
  if (!(submittingAt < report.submissionCutoff)) return "failed";
  const result = await sendMail({
    to: recipient.email, ...mail, idempotencyKey: `stock-email/${restaurant.id}/${day}/${mailboxKey}`,
    signal: AbortSignal.timeout(Math.min(PROVIDER_TIMEOUT_MS, remaining)),
  });
  // The same key with a different payload means the provider already used it.
  if (!result.sent && !(result.status === 409 && result.code === "invalid_idempotent_request")) return "failed";

  const { error: recordError } = await db.from("stock_email_deliveries")
    .upsert(delivery, { onConflict: "restaurant_id,send_day,email_key", ignoreDuplicates: true });
  if (recordError) throw new Error("Could not record inventory email delivery", { cause: recordError });
  return "sent";
}
