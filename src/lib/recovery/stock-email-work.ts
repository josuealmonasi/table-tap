import { DEFAULT_TIME_ZONE } from "@/lib/open-menus";
import { everyRow } from "@/lib/paged";
import { can, dashboardFrozen, type PlanLimits, type PlanStatus } from "@/lib/plan";
import { dueStockEmailDay, inStockEmailRetryWindow, previousStockEmailDay } from "@/lib/stock-email/schedule";
import { parseStockEmail, stockEmailSections, withDefaults } from "@/lib/stock-email/settings";
import type { RecoveryContext } from "./job";

type Db = RecoveryContext["db"];
export const STOCK_RESTAURANT_COLUMNS = "id, name, owner_id, timezone, low_stock_threshold, stock_email, suspended_at, plan_status, trial_ends_at, stripe_subscription_id, plan_limits(*)";
export interface StockRestaurant {
  id: string;
  name: string;
  owner_id: string | null;
  timezone: string | null;
  low_stock_threshold: number;
  stock_email: unknown;
  suspended_at: string | null;
  plan_status: PlanStatus;
  trial_ends_at: string | null;
  stripe_subscription_id: string | null;
  plan_limits: PlanLimits | null;
}

interface Send {
  send_day: string;
  status: "sending" | "sent" | "failed" | "empty";
  attempts: number;
  claimed_at: string;
}
interface Candidate extends StockRestaurant {
  stock_email_sends: Send[];
}

export const stockEmailTimezone = (restaurant: StockRestaurant): string => restaurant.timezone ?? DEFAULT_TIME_ZONE;

/** What the restaurant's tier carries today; null when suspended, frozen, or its trial is over. */
export function activeLimits(restaurant: Pick<StockRestaurant, "plan_limits" | "suspended_at" | "plan_status" | "trial_ends_at" | "stripe_subscription_id">,
  now: Date): PlanLimits | null {
  if (!restaurant.plan_limits || restaurant.suspended_at || dashboardFrozen(restaurant.plan_status)) return null;
  // An expired app trial falls back to Carta. This read must not settle the trial.
  if (restaurant.plan_status === "trialing" && !restaurant.stripe_subscription_id &&
      restaurant.trial_ends_at && Date.parse(restaurant.trial_ends_at) <= now.getTime()) return null;
  return restaurant.plan_limits;
}

export function stockEmailEligibility(restaurant: StockRestaurant, now: Date) {
  const limits = activeLimits(restaurant, now);
  if (!limits) return null;
  const parsed = parseStockEmail(restaurant.stock_email);
  if (!parsed?.enabled) return null;
  const settings = withDefaults(parsed);
  const sections = stockEmailSections(settings, can(limits, "inventory"), can(limits, "costs"));
  return sections.products || sections.ingredients ? { settings, limits, sections } : null;
}

type Eligibility = NonNullable<ReturnType<typeof stockEmailEligibility>>;
export interface StockEmailSendWork {
  kind: "send";
  restaurant: StockRestaurant;
  day: string;
  eligibility: Eligibility;
  retry: boolean;
  firstClaimedAt?: string;
}
export type StockEmailWork = StockEmailSendWork | { kind: "expire"; restaurant: StockRestaurant; day: string; claimedAt: string };

export function canRetryStockEmailDay(restaurant: StockRestaurant, day: string, now: Date): boolean {
  const timezone = stockEmailTimezone(restaurant);
  return inStockEmailRetryWindow(now, timezone) && day === previousStockEmailDay(now, timezone);
}

export async function readStockEmailRestaurant(db: Db, restaurantId: string, memberId?: string | null) {
  const query = db.from("restaurants").select(memberId ? `${STOCK_RESTAURANT_COLUMNS}, staff(user_id)` : STOCK_RESTAURANT_COLUMNS)
    .eq("id", restaurantId);
  const { data, error } = await (memberId ? query.eq("staff.user_id", memberId) : query)
    .maybeSingle<StockRestaurant & { staff?: { user_id: string }[] }>();
  if (error) throw new Error("Could not recheck the inventory email restaurant", { cause: error });
  return data;
}

const staleClaim = (send: Send, now: Date): boolean =>
  send.status === "sending" && Date.parse(send.claimed_at) < now.getTime() - 15 * 60_000;

const retryable = (send: Send, now: Date): boolean =>
  send.attempts < 5 && (send.status === "failed" || staleClaim(send, now));

export async function stockEmailWork(db: Db, now: Date, signal?: AbortSignal): Promise<StockEmailWork[]> {
  // UTC dates only bound the joined rows. Each candidate is checked on its own clock.
  const earliest = new Date(now.getTime() - 2 * 86_400_000).toISOString().slice(0, 10);
  const latest = new Date(now.getTime() + 86_400_000).toISOString().slice(0, 10);
  const restaurants = await everyRow<Candidate>((a, b) => {
    const query = db.from("restaurants")
      .select(`${STOCK_RESTAURANT_COLUMNS}, stock_email_sends(send_day, status, attempts, claimed_at)`)
      .contains("stock_email", { enabled: true })
      .gte("stock_email_sends.send_day", earliest).lte("stock_email_sends.send_day", latest)
      .order("id").range(a, b);
    return (signal ? query.abortSignal(signal) : query).returns<Candidate[]>();
  }, "restaurants with inventory email enabled");

  const work: StockEmailWork[] = [];
  for (const restaurant of restaurants) {
    const timezone = stockEmailTimezone(restaurant);
    const yesterday = previousStockEmailDay(now, timezone);
    const prior = restaurant.stock_email_sends.find(send => send.send_day === yesterday);
    const retryWindow = inStockEmailRetryWindow(now, timezone);
    if (prior && !retryWindow && staleClaim(prior, now)) {
      work.push({ kind: "expire", restaurant, day: yesterday, claimedAt: prior.claimed_at });
    }
    const eligibility = stockEmailEligibility(restaurant, now);
    if (!eligibility) continue;
    if (prior && retryWindow && retryable(prior, now)) {
      work.push({ kind: "send", restaurant, day: yesterday, eligibility, retry: true,
        firstClaimedAt: prior.attempts === 1 ? prior.claimed_at : undefined });
    }
    const today = dueStockEmailDay(eligibility.settings, now, timezone);
    if (!today) continue;
    const current = restaurant.stock_email_sends.find(send => send.send_day === today);
    if (!current || retryable(current, now)) {
      work.push({ kind: "send", restaurant, day: today, eligibility, retry: false,
        firstClaimedAt: current?.attempts === 1 ? current.claimed_at : undefined });
    }
  }
  return work;
}
