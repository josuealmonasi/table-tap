import { DEFAULT_LOCALE, isLocale } from "@/lib/i18n";
import { mailConfigured, sendMail } from "@/lib/mail";
import { weeklyStopToken } from "@/lib/weekly-report-token";
import { hasTime, runBatch, type PendingItem, type RecoveryContext, type RecoveryResult } from "./job";
import { activeLimits, STOCK_RESTAURANT_COLUMNS, type StockRestaurant } from "./stock-email-work";
import { readWeeklyFigures, type WeeklyFigures } from "./weekly-figures";
import { weeklyMail } from "./weekly-mail";

export const WEEKLY_AGE_BASIS = "restaurant local Monday 08:00";
const SEND_TIMEOUT_MS = 5_000;

interface Due extends PendingItem {
  id: string;
  user_id: string;
  week_start: string;
  email: string;
  is_owner: boolean;
  locale: string | null;
}
interface Week { restaurant: StockRestaurant & { currency: string }; timezone: string; figures: WeeklyFigures | null }

/**
 * Monday's email (schema.sql, "The weekly report"). The database writes down
 * who is due, one row per person and week; each row is claimed right before
 * its own request, so a second run never sends it again. An answer we never
 * saw ends as `uncertain`: a report missed is better than one received twice.
 */
export async function recoverWeeklyReports(context: RecoveryContext): Promise<RecoveryResult> {
  const { db } = context;
  // Without a mail provider nothing is written down, so no week is spent.
  if (!mailConfigured()) return { done: 0, pending: 0, failed: 0, oldest_pending_at: null, oldest_pending_age_seconds: null, age_basis: WEEKLY_AGE_BASIS };
  const { error } = await db.rpc("queue_weekly_reports_v1");
  if (error) throw new Error(`weekly report queue: ${error.message}`);
  // The owner and the managers of one restaurant read the same week.
  const weeks = new Map<string, Promise<Week>>();
  return runBatch<Due>("weekly report", context, (limit, offset = 0) => db.from("weekly_reports_due")
    .select("id, restaurant_id, user_id, week_start, created_at, email, is_owner, locale", { count: "exact" })
    .order("created_at").order("restaurant_id").order("id").range(offset, offset + limit - 1).returns<Due[]>(),
  async row => {
    const key = `${row.restaurant_id}/${row.week_start}`;
    if (!weeks.has(key)) weeks.set(key, readWeek(context, row));
    return deliver(context, row, await weeks.get(key)!);
  }, WEEKLY_AGE_BASIS);
}

async function readWeek({ db }: RecoveryContext, row: Due): Promise<Week> {
  const { data, error } = await db.from("restaurants").select(`${STOCK_RESTAURANT_COLUMNS}, currency`)
    .eq("id", row.restaurant_id).single<StockRestaurant & { currency: string }>();
  if (error || !data) throw new Error("Could not read the restaurant for its weekly report", { cause: error });
  const now = new Date();
  // The queue only holds restaurants with a zone: their Monday came from it.
  const timezone = data.timezone!;
  const figures = await readWeeklyFigures(db, { id: data.id, currency: data.currency, timezone, limits: activeLimits(data, now) }, row.week_start, now);
  return { restaurant: data, timezone, figures };
}

async function deliver(context: RecoveryContext, row: Due, { restaurant, timezone, figures }: Week): Promise<boolean> {
  const { db } = context;
  if (!hasTime(context)) return false;
  const { data: attempt, error } = await db.rpc("claim_weekly_report_v1", { p_report: row.id });
  if (error) throw new Error("Could not claim the weekly report", { cause: error });
  if (!attempt) return false;
  const finish = async (outcome: "sent" | "retry" | "failed" | "uncertain", reason: string | null) => {
    const { data, error: failed } = await db.rpc("finish_weekly_report_v1", {
      p_report: row.id, p_attempt: attempt, p_outcome: outcome, p_error: reason });
    if (failed || !data) throw new Error("Could not record the weekly report's outcome", { cause: failed });
  };
  // Every sale of the week was refunded after it was queued: there is no week to tell.
  if (!figures) { await finish("failed", "no sales left"); return true; }

  const locale = isLocale(row.locale) ? row.locale : DEFAULT_LOCALE;
  const origin = process.env.NEXT_PUBLIC_SITE_URL ?? "https://tabletap.shop";
  const token = weeklyStopToken({ restaurantId: row.restaurant_id, userId: row.user_id, locale });
  const mail = weeklyMail(figures, { name: restaurant.name, currency: restaurant.currency, timezone, locale, owner: row.is_owner,
    dashboard: new URL("/dashboard", origin).href,
    stop: new URL(`/weekly-report/stop?t=${token}`, origin).href,
    oneClick: new URL(`/api/weekly-report/stop?t=${token}`, origin).href });
  const remaining = Math.max(1, Math.min(SEND_TIMEOUT_MS, context.deadline - Date.now()));
  const result = await sendMail({ ...mail, to: row.email, idempotencyKey: `weekly-report/${row.id}/${attempt}`,
    signal: AbortSignal.timeout(remaining), throwOnUncertainDelivery: true }).catch(() => null);
  if (!result) { await finish("uncertain", "no answer"); throw new Error("Weekly report delivery is uncertain"); }
  if (result.sent) { await finish("sent", null); return true; }
  const retry = result.reason === "unconfigured" || Boolean(result.retryable);
  await finish(retry ? "retry" : "failed", [result.reason, result.status, result.code].filter(Boolean).join(" "));
  throw new Error("Weekly report refused by the mail provider");
}
