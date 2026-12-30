import { currentPrice } from "@/lib/founding";
import type { PlanName } from "@/lib/plan";

/** How often a subscription is charged. */
export type BillingInterval = "month" | "year";

/** A year costs this many months: two of the twelve are free. */
export const YEAR_IN_MONTHS = 10;

/** An interval from untrusted input. A page opened before years were sold sends none: monthly. */
export function readInterval(value: unknown): BillingInterval | null {
  if (value === undefined) return "month";
  return value === "month" || value === "year" ? value : null;
}

/** The one interval a Stripe Price bills, or null when we do not sell it. */
export function priceInterval(recurring: { interval: string; interval_count: number } | null | undefined): BillingInterval | null {
  if (recurring?.interval_count !== 1) return null;
  return recurring.interval === "month" || recurring.interval === "year" ? recurring.interval : null;
}

/** What one charge comes to, from the price of a month. */
export function intervalPrice(monthly: number, interval: BillingInterval): number {
  return interval === "year" ? Math.round(monthly * YEAR_IN_MONTHS * 100) / 100 : monthly;
}

/** The subscription a restaurant already has, as the Stripe sync stored it. */
export interface OwnSubscription {
  plan: PlanName;
  price: number;
  interval: BillingInterval;
  founder: boolean;
}

/**
 * The price of a month for this restaurant on this plan.
 *
 * A founder keeps their price while they keep the plan. Paying for a year
 * instead of a month is the same plan, so a year is ten of THEIR months.
 */
export function monthlyOffer(
  limits: { plan: PlanName; monthly_price: number; list_price?: number | null },
  taken: number,
  own: OwnSubscription | null,
): number {
  const listed = currentPrice(limits, taken);
  if (!own?.founder || own.plan !== limits.plan) return listed;
  const theirs = own.interval === "year" ? own.price / YEAR_IN_MONTHS : own.price;
  return Math.min(listed, theirs);
}
