import { readAnalyticsOrders } from "@/lib/analytics-read";
import { salesRevenue } from "@/lib/report-revenue";
import { readCosts } from "@/lib/costs/server";
import type { PriceRise } from "@/lib/costs/price-rises";
import type { UnitMargin } from "@/lib/costs/margins";
import { readStock } from "@/lib/costs/stock-server";
import type { Suggestion } from "@/lib/costs/stock";
import { startOfLocalDay } from "@/lib/day-window";
import { round2 } from "@/lib/money";
import { can, type PlanLimits } from "@/lib/plan";
import { withReturnComponents } from "@/lib/return-components";
import { DEPOSIT_TOLERANCE, type DepositDay } from "@/lib/terminal";
import { readTerminal } from "@/lib/terminal-server";
import type { RecoveryContext } from "./job";

type Db = RecoveryContext["db"];
/** A product is named when it lost at least this much of its price: cents are not news. */
const NOTABLE_DROP = 0.01;
/** How many lines a list in the email carries before it says how many more there are. */
export const WEEKLY_LIST = 6;

export interface WeeklyRestaurant {
  id: string;
  currency: string;
  timezone: string;
  /** What its tier carries today; null leaves only the sales. */
  limits: PlanLimits | null;
}

export interface WeeklyDeposits {
  checked: number;
  short: { day: string; missing: number }[];
  /** Days whose deposit should have arrived this week and nobody recorded. */
  unrecorded: number;
}

/** A product that leaves less than a week ago, and the ingredients that rose. */
export interface WeeklyDrop { name: string; less: number; because: string[] }

export interface WeeklyFigures {
  from: Date;
  lastDay: Date;
  sales: number;
  /** Against the week before, in percent; null when that one had no sales. */
  change: number | null;
  orders: number;
  regulars: { returning: number; first: number; rewards: number } | null;
  deposits: WeeklyDeposits | null;
  margins: { drops: WeeklyDrop[]; belowCost: string[] } | null;
  buy: Pick<Suggestion, "name" | "unit" | "packs" | "packSize" | "cost" | "currency" | "urgent">[] | null;
}

/** Midnight in the restaurant's zone of a calendar day, some days after it. */
function localMidnight(day: string, plusDays: number, timeZone: string): Date {
  const noon = new Date(`${day}T12:00:00Z`);
  noon.setUTCDate(noon.getUTCDate() + plusDays);
  // Noon UTC falls on the same calendar day from UTC-11 to UTC+11, Mexico and the US included.
  return startOfLocalDay(noon, timeZone);
}

function plusDays(day: string, days: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** The deposits somebody recorded during the week, and those due in it that nobody did. */
export function depositsOfWeek(days: DepositDay[], weekStart: string, from: Date, to: Date): WeeklyDeposits | null {
  const recorded = days.filter(d => d.deposit && d.deposit.created_at >= from.toISOString() && d.deposit.created_at < to.toISOString());
  const short = recorded.filter(d => d.status === "short").map(d => ({
    day: d.day, missing: round2(d.expected + d.late - Number(d.deposit!.received)),
  })).filter(d => d.missing >= DEPOSIT_TOLERANCE).sort((a, b) => a.day.localeCompare(b.day));
  // A restaurant that never records a deposit does not use this: no weekly scolding.
  // Older ones were in the email of their own week, or the list grows for ever.
  const unrecorded = days.some(d => d.deposit)
    ? days.filter(d => !d.deposit && d.status === "overdue" && d.expectedOn >= weekStart && d.expectedOn < plusDays(weekStart, 7)).length : 0;
  return recorded.length || unrecorded ? { checked: recorded.length, short, unrecorded } : null;
}

/** One line per product: a week in which milk and coffee both rose is one worse latte. */
export function marginsOfWeek(rises: PriceRise[], margins: UnitMargin[]): WeeklyFigures["margins"] {
  const drops = new Map<string, WeeklyDrop>();
  for (const rise of rises) for (const p of rise.products) {
    const drop = drops.get(p.itemId) ?? { name: p.name, less: 0, because: [] };
    drop.less = round2(drop.less + p.marginBefore - p.marginAfter);
    drop.because.push(rise.name);
    drops.set(p.itemId, drop);
  }
  const net = new Map(margins.map(m => [m.itemId, m.net]));
  const notable = [...drops].filter(([id, d]) => d.less >= NOTABLE_DROP * (net.get(id) ?? 0)).map(([, d]) => d);
  const belowCost = margins.filter(m => !m.isAddon && m.margin !== null && m.margin < 0).map(m => m.name);
  if (!notable.length && !belowCost.length) return null;
  return { drops: notable.sort((a, b) => b.less - a.less), belowCost };
}

export async function readWeeklyFigures(db: Db, restaurant: WeeklyRestaurant, weekStart: string, now: Date): Promise<WeeklyFigures | null> {
  const { id, currency, timezone, limits } = restaurant;
  const from = localMidnight(weekStart, 0, timezone);
  const to = localMidnight(weekStart, 7, timezone);
  const before = localMidnight(weekStart, -7, timezone);
  const read = async (start: Date, end: Date) => {
    const orders = await readAnalyticsOrders(db, id, currency, start.toISOString(), end.toISOString());
    return { count: orders.length, sales: (await withReturnComponents(db, id, orders)).reduce((n, o) => n + salesRevenue(o), 0) };
  };
  const week = await read(from, to);
  if (week.sales <= 0) return null;

  const allows = (feature: Parameters<typeof can>[1]) => Boolean(limits && can(limits, feature));
  const [previous, regulars, terminal, costs, stock] = await Promise.all([
    read(before, from),
    allows("loyalty") ? readRegulars(db, id, weekStart) : null,
    allows("pos") ? readTerminal(id, timezone, now, currency) : null,
    // Its price changes reach back to the week's Monday.
    allows("costs") ? readCosts(id, now, Math.ceil((now.getTime() - from.getTime()) / 86_400_000)) : null,
    allows("costs") ? readStock(id, now, db) : null,
  ]);
  return {
    from, lastDay: localMidnight(weekStart, 6, timezone),
    sales: round2(week.sales), orders: week.count,
    change: previous.sales > 0 ? Math.round(100 * (week.sales - previous.sales) / previous.sales) : null,
    regulars,
    deposits: terminal && depositsOfWeek(terminal.days, weekStart, from, to),
    margins: costs && marginsOfWeek(costs.rises, costs.margins),
    buy: stock?.suggestions.length ? [...stock.suggestions].sort((a, b) => Number(b.urgent) - Number(a.urgent)) : null,
  };
}

async function readRegulars(db: Db, restaurantId: string, weekStart: string): Promise<WeeklyFigures["regulars"]> {
  const { data, error } = await db.rpc("weekly_regulars_v1", {
    p_restaurant: restaurantId, p_from: weekStart, p_to: plusDays(weekStart, 7),
  }).single<{ returning_cards: number; new_cards: number; rewards: number }>();
  if (error || !data) throw new Error("Could not read the week's visits", { cause: error });
  const { returning_cards: returning, new_cards: first, rewards } = data;
  return returning || first || rewards ? { returning, first, rewards } : null;
}
