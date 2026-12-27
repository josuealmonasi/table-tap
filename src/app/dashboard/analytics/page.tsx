import { readDisputeReport } from "@/lib/disputes/read";
import { reportDiscounts } from "@/lib/report-discounts";
import { withReturnComponents } from "@/lib/return-components";
import { getLocale } from "@/lib/i18n/server";
import { dateLocale } from "@/lib/format";
import { requireManager } from "@/lib/page-guard";
import { ConfirmProvider } from "@/components/ui/ConfirmDialog.react-component";
import { readAnalyticsOrders, readCortePayments } from "@/lib/analytics-read";
import {
  computeAnalytics,
  normalisePeriod,
  periodRange,
} from "@/lib/analytics";
import AnalyticsView, { type RatedDish } from "@/components/dashboard/analytics/AnalyticsView.react-component";
import { saleReturnSummary } from "@/lib/refunds/reporting";
import { createAdminClient } from "@/lib/supabase/admin";
import { unwrap } from "@/lib/ordering-data";
import { getPlan } from "@/lib/plan-server";
import { can } from "@/lib/plan";
import { programOf } from "@/lib/loyalty/server";
import { readLoyaltyStats } from "@/lib/loyalty/analytics-read";
import { DEFAULT_TIME_ZONE } from "@/lib/open-menus";
import { startOfLocalDay, startOfNextLocalDay } from "@/lib/day-window";
import { otherCurrencyTakings } from "@/lib/other-currency-takings";
import { corteFrom } from "@/lib/corte";
import { readTipGroups, readTipPeople, readTipPeriod } from "@/lib/tip-split-server";
import { readCorteAdjustments } from "@/lib/corte-adjustments";
import { todaysShiftViews } from "@/lib/cash-shift-server";
import { readTerminalReport } from "@/lib/terminal-report";
import { readSaldoBalanceReport, reportMonths } from "@/lib/saldo/balance-report";
import { staffCanOfferSaldo } from "@/lib/saldo/staff-visibility";
import { everyRow } from "@/lib/paged";
import { OFFLINE_MAX_AGE_DAYS } from "@/lib/offline-sale";
import type { OfflineSaleRow } from "@/components/dashboard/analytics/OfflineSalesCard.react-component";

/** How long a sale rung offline stays in the review after the last day it could arrive. */
const OFFLINE_REVIEW_DAYS = 14;

export const dynamic = "force-dynamic";

// /dashboard/analytics — sales insights for the owner and managers.
// Kitchen never sees money aggregates, so it's bounced to the orders board.
export default async function AnalyticsPage({
  searchParams,
}: {
  searchParams: Promise<{ period?: string }>;
}) {
  const membership = await requireManager();

  const period = normalisePeriod((await searchParams).period);
  // The restaurant's own calendar, not the host's — see lib/day-window.
  const timeZone = membership.restaurant.timezone ?? DEFAULT_TIME_ZONE;
  const now = new Date();
  const { start, end } = periodRange(period, now, timeZone);
  const admin = createAdminClient();

  // Unwrapped, like every read on this page: a failed read taken as empty
  // told the owner they had sold nothing and the drawer held nothing. The error
  // screen offers a retry instead, which is the honest answer.
  // Every row of the period: one read stops at the server's row cap without
  // saying so, and a month of a busy café read at once is its first thousand
  // orders. A failed page throws to the error screen, like any failed read.
  const rows = await readAnalyticsOrders(admin, membership.restaurant.id, membership.restaurant.currency, start.toISOString(), end.toISOString());

  const returnSummary = await saleReturnSummary(admin, membership.restaurant.id, membership.restaurant.currency, start.toISOString(), end.toISOString());
  const locale = await getLocale();
  const data = computeAnalytics(await withReturnComponents(admin, membership.restaurant.id, rows), period, timeZone, now, locale);

  // The register close is always TODAY, whatever period the charts are showing.
  // A corte is the thing somebody signs at the end of a shift; a corte "for the
  // last 30 days" is not a document anybody counts a drawer against.
  //
  // Money that arrived comes from the ledger, where an amount is a number the
  // database checked rather than a word in a sentence. Money that never
  // arrived is separate: write-offs come from the log; discounts from the
  // order snapshot and transactional staff redemptions.
  //
  // Both read with the secret key: neither is readable from a browser and both
  // stay that way, and this page is already manager-gated.
  const dayStart = startOfLocalDay(now, timeZone);
  const dayEnd = startOfNextLocalDay(now, timeZone);
  const since = dayStart.toISOString();
  const until = dayEnd.toISOString();

  const [paidRows, adjustments, owedRows, chargedRows, otherCurrencies, discounted] = await Promise.all([
    readCortePayments(admin, membership.restaurant.id, membership.restaurant.currency, since, until),
    // Write-offs, logged refunds and completed returns: the reader the daily
    // digest shares, so its cash and card lines match this corte.
    readCorteAdjustments(admin, membership.restaurant.id, membership.restaurant.currency, since, until),
    // What customers owe on their accounts right now, however old, in this
    // currency only. An old MX$100 debt cannot become US$100 after settings change.
    everyRow<{ total: number }>((a, b) => admin
      .from("orders")
      .select("total")
      .eq("restaurant_id", membership.restaurant.id).eq("currency", membership.restaurant.currency)
      .not("account_id", "is", null)
      .eq("paid", false).eq("written_off", false)
      .neq("status", "cancelled")
      .order("id").range(a, b), "what customer accounts owe"),
    // Food put on a customer's account today: out of the kitchen, owed, and in
    // nobody's drawer. Read from the orders the charge stamped, not from its
    // log line, which a failed insert loses for good (sweep 8, finding 6).
    // A charge cancelled or written off since is not owed, as `owedRows` says.
    everyRow<{ total: number }>((a, b) => admin
      .from("orders")
      .select("total")
      .eq("restaurant_id", membership.restaurant.id).eq("currency", membership.restaurant.currency)
      .not("account_id", "is", null)
      .neq("status", "cancelled").eq("written_off", false)
      .gte("charged_at", since).lt("charged_at", until)
      .order("id").range(a, b), "today's account charges"),
    otherCurrencyTakings(membership.restaurant.id, membership.restaurant.currency, since, until, { exclusiveEnd: true }),
    reportDiscounts(admin, membership.restaurant.id, membership.restaurant.currency, since, until),
  ]);
  const corte = {
    ...corteFrom(paidRows, adjustments.verified),
    otherCurrencies,
    discounted,
    onAccount: Math.round(chargedRows.reduce((s, o) => s + Number(o.total), 0) * 100) / 100,
    accountsOwed: Math.round(owedRows.reduce((s, o) => s + Number(o.total), 0) * 100) / 100,
    unverifiedAdjustments: adjustments.unverified,
  };
  // The drawer it is counted against, shift by shift: today's, and the one
  // still open. A failed read throws to the error screen — a drawer shown as
  // empty would be a wrong number to count to.
  const shifts = await todaysShiftViews(membership.restaurant.id, dayStart, dayEnd, now);
  // Tips are shared after the close, often the next morning, or once a week or
  // a month: never only today's.
  const [tipGroups, tipPeople, tipPeriod] = await Promise.all([
    readTipGroups(membership.restaurant.id, now), readTipPeople(membership.restaurant.id), readTipPeriod(membership.restaurant.id),
  ]);
  // In the owner's language: the day is words, and "martes 23 de septiembre"
  // above an English corte is a Spanish sentence on an English page.
  const dayLabel = new Intl.DateTimeFormat(dateLocale(locale), {
    timeZone,
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  }).format(now);

  // What people thought of the dishes. The function aggregates per dish; the
  // names come from the menu, to avoid running the same query twice.
  const [statsRes, dishesRes] = await Promise.all([
    admin.rpc("dish_rating_stats", { p_restaurant_id: membership.restaurant.id }),
    admin
      .from("menu_items")
      .select("id, name, emoji")
      .eq("restaurant_id", membership.restaurant.id),
  ]);
  const stats = unwrap(statsRes, "the dish ratings");
  const dishes = unwrap(dishesRes, "the dishes");
  const nameOf = new Map(
    ((dishes ?? []) as { id: string; name: string; emoji: string | null }[]).map(d => [
      d.id,
      d,
    ]),
  );
  const rated = ((stats ?? []) as { item_id: string; avg_rating: number; rating_count: number }[])
    .map(r => {
      const dish = nameOf.get(r.item_id);
      return dish
        ? {
            itemId: r.item_id,
            name: dish.name,
            emoji: dish.emoji,
            avg: Number(r.avg_rating),
            count: Number(r.rating_count),
          }
        : null;
    })
    .filter(Boolean)
    .sort((a, b) => b!.count - a!.count)
    .slice(0, 12) as RatedDish[];

  // The visit card over the same period as the charts, for a restaurant that
  // runs one. Read with the secret key, like the corte: none of it is readable
  // from a browser, and this page is already manager-gated.
  const plan = await getPlan(membership.restaurant.id);
  const loyalty =
    plan && can(plan.limits, "loyalty") && (await programOf(membership.restaurant.id))
      ? await readLoyaltyStats(admin, membership.restaurant.id, start, end)
      : null;

  // The restaurant's own card terminal, on a tier with the till: what it took
  // and what the bank should deposit. A failed read throws to the error
  // screen, like the corte — a deposit shown as missing is a wrong number.
  const terminal = plan && can(plan.limits, "pos") ? await readTerminalReport(membership.restaurant.id, timeZone, membership.restaurant.currency, now) : null;
  // What customers hold in prepaid balance, over the charts' period. Any account
  // keeps it here: the debt outlives the switch and the plan.
  const saldo = await staffCanOfferSaldo(membership.restaurant.id, membership.restaurant.currency, plan?.limits ?? null)
    ? { report: await readSaldoBalanceReport(admin, membership.restaurant.id, start, end), months: reportMonths(now, timeZone) }
    : null;
  // The till's sales rung without a connection, so a manager sees every one
  // whose amount the menu would not have charged. Over the whole window a
  // held sale can still arrive in, plus two weeks to see it: a sale sent 20
  // days late is dated 20 days ago, and a 14-day window by that date hid it
  // the moment it arrived. Every flagged one, paged — never the newest 200.
  const offlineSince = new Date(now.getTime() - (OFFLINE_MAX_AGE_DAYS + OFFLINE_REVIEW_DAYS) * 86_400_000).toISOString();
  const [offlineCountRes, offlineFlagged] = await Promise.all([
    admin.from("orders").select("id", { count: "exact", head: true })
      .eq("restaurant_id", membership.restaurant.id).eq("currency", membership.restaurant.currency).not("offline_at", "is", null).gte("offline_at", offlineSince),
    everyRow<OfflineSaleRow>((a, b) => admin.from("orders").select("id, offline_at, total, offline_drift")
      .eq("restaurant_id", membership.restaurant.id).eq("currency", membership.restaurant.currency).not("offline_at", "is", null).gte("offline_at", offlineSince)
      .or("offline_drift.is.null,offline_drift.gte.0.01,offline_drift.lte.-0.01")
      .order("id").range(a, b), "the sales rung without a connection"),
  ]);
  if (offlineCountRes.error) throw new Error(`the sales rung without a connection: ${offlineCountRes.error.message}`);

  // The drawer's withdrawals are struck off through a confirm dialog.
  return (
    <ConfirmProvider>
    <AnalyticsView
      data={data}
      disputes={await readDisputeReport(membership.restaurant.id, start.toISOString(), end.toISOString())}
      returnSummary={returnSummary}
      period={period}
      currency={membership.restaurant.currency}
      restaurantId={membership.restaurant.id}
      rated={rated}
      corte={corte}
      shifts={shifts}
      tips={{ groups: tipGroups, period: tipPeriod, people: tipPeople }}
      timeZone={timeZone}
      restaurantName={membership.restaurant.name}
      dayLabel={dayLabel}
      loyalty={loyalty}
      terminal={terminal}
      saldo={saldo}
      offlineCount={offlineCountRes.count ?? 0}
      offlineDays={OFFLINE_MAX_AGE_DAYS + OFFLINE_REVIEW_DAYS}
      offlineSales={offlineFlagged
        .map(o => ({ ...o, total: Number(o.total), offline_drift: o.offline_drift === null ? null : Number(o.offline_drift) }))
        .sort((x, y) => y.offline_at.localeCompare(x.offline_at))}
    />
    </ConfirmProvider>
  );
}
