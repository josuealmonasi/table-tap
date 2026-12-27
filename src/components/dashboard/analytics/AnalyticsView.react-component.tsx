"use client";

import DisputeSummary from "../disputes/DisputeSummary.react-component";
import type { DisputeReport } from "@/lib/disputes/types";
import type { ReturnSummary } from "@/lib/refunds/reporting";
import Link from "next/link";
import { formatMoney } from "@/lib/format";
import { RatingIcon } from "@/components/ui/icons.react-component";
import { PERIODS, type Analytics, type Period } from "@/lib/analytics";
import { useT } from "@/lib/i18n/context";
import CorteCard from "./CorteCard.react-component";
import TipSplitCard from "@/components/dashboard/tips/TipSplitCard.react-component";
import type { TipGroup, TipPeriod, TipPerson } from "@/lib/tip-split";
import SaldoBalanceCard from "./SaldoBalanceCard.react-component";
import type { SaldoBalanceReport } from "@/lib/saldo/balance-report";
import LoyaltyStatsCard from "./LoyaltyStatsCard.react-component";
import type { LoyaltyStats } from "@/lib/loyalty/analytics";
import type { Corte } from "@/lib/corte";
import type { ShiftView } from "@/lib/cash-shift";
import Breadcrumb from "@/components/layout/Breadcrumb.react-component";
import OrderHistory from "@/components/dashboard/OrderHistory.react-component";
import type { TerminalReport } from "@/lib/terminal-report";
import TerminalReportView from "./TerminalReport.react-component";
import OfflineSalesCard, { type OfflineSaleRow } from "./OfflineSalesCard.react-component";

/** A dish with its star average and how many people rated it. */
export interface RatedDish {
  itemId: string;
  name: string;
  emoji: string | null;
  avg: number;
  count: number;
}

interface AnalyticsViewProps {
  disputes?: DisputeReport;
  data: Analytics;
  returnSummary?: ReturnSummary;
  period: Period;
  currency: string;
  restaurantId: string;
  rated: RatedDish[];
  /** Today's register close, whatever period the charts are showing. */
  corte: Corte;
  /** Today's shifts at the cash drawer. */
  shifts: ShiftView[];
  /** The tips to share, how they are grouped, and who can take part. */
  tips?: { groups: TipGroup[]; period: TipPeriod; people: TipPerson[] } | null;
  /** The restaurant's own clock, for the times a withdrawal was made. */
  timeZone: string;
  restaurantName: string;
  dayLabel: string;
  /** The visit card over the same period, where the restaurant runs one. */
  loyalty?: LoyaltyStats | null;
  /** The restaurant's own card terminal and its deposits, on a tier with the till. */
  terminal?: TerminalReport | null;
  /** Customers' prepaid balances over the same period, where the restaurant has any. */
  saldo?: { report: SaldoBalanceReport; months: string[] } | null;
  /** How many sales the till rang without a connection over `offlineDays`. */
  offlineCount?: number;
  offlineDays?: number;
  /** Of those, every one a manager should look at. */
  offlineSales?: OfflineSaleRow[];
}

/** Read-only analytics dashboard: stat tiles, revenue-by-day, top items, hours. */
const PERIOD_KEY: Record<string, string> = {
  today: "analytics.periodToday",
  "7d": "analytics.period7d",
  "30d": "analytics.period30d",
  month: "analytics.periodMonth",
};

export default function AnalyticsView({
  data,
  disputes,
  returnSummary,
  period,
  currency,
  restaurantId,
  rated,
  corte,
  shifts,
  tips,
  timeZone,
  restaurantName,
  dayLabel,
  loyalty = null,
  terminal = null,
  offlineCount = 0,
  offlineDays = 0,
  offlineSales = [],
  saldo,
}: AnalyticsViewProps) {
  const t = useT();
  const maxDay = Math.max(1, ...data.byDay.map(d => d.revenue));
  // One label per this many days: seven or so, whatever the period.
  const dayStep = Math.max(1, Math.ceil(data.byDay.length / 7));
  const maxHour = Math.max(1, ...data.byHour.map(h => h.count));
  const money = (n: number) => formatMoney(n, currency);

  return (
    <div className="tt-dash">
      <div className="container">
        <header className="tt-dash-head">
          <Breadcrumb
            trail={[
              { labelKey: "nav.dashboard", href: "/dashboard" },
              { labelKey: "nav.analytics" },
            ]}
          />
        </header>

        <nav className="tt-board-tabs" aria-label={t("nav.analytics")}>
          {PERIODS.map(p => (
            <Link
              key={p.key}
              href={`/dashboard/analytics?period=${p.key}`}
              className={`tt-board-tab ${p.key === period ? "tt-board-tab-active" : ""}`}
              aria-current={p.key === period ? "page" : undefined}
            >
              {t(PERIOD_KEY[p.key] ?? p.label)}
            </Link>
          ))}
        </nav>

        <div className="tt-analytics-tiles">
          <Tile label={t("analytics.revenue")} value={money(data.revenue)} accent />
          <Tile label={t("analytics.orders")} value={String(data.orderCount)} />
          <Tile label={t("analytics.avgTicket")} value={money(data.avgTicket)} />
          <Tile label={t("analytics.tips")} value={money(data.tips)} />
        </div>

        {returnSummary && <section className="tt-section">
          <h3 className="tt-serif">{t("returns.title")}</h3>
          <p className="tt-muted">{t("returns.reportHelp")}</p>
          <p>{t("returns.completedPeriod")}: <strong>{money(returnSummary.completed)}</strong></p>
          <p>{t("receipt.returnPending")}: <strong>{money(returnSummary.pending)}</strong></p>
        </section>}

        {disputes && <DisputeSummary report={disputes} />}

        {/* The register close, first among the sections: it is the thing a
            manager comes here for at the end of a shift, and unlike everything
            below it is always today, whatever period the charts are showing. */}
        <CorteCard
          corte={corte}
          shifts={shifts}
          currency={currency}
          restaurantName={restaurantName}
          day={dayLabel}
          timeZone={timeZone}
        />

        {tips && tips.groups.length > 0 && (
          <TipSplitCard groups={tips.groups} period={tips.period} people={tips.people} timeZone={timeZone} restaurantName={restaurantName} />
        )}

        {/* What the terminal should deposit sits under the corte: both are
            the money the counter took, one in the drawer and one on its way
            to the bank. */}
        {terminal && <TerminalReportView report={terminal} timeZone={timeZone} />}
        {saldo && <SaldoBalanceCard report={saldo.report} months={saldo.months} />}

        {offlineCount > 0 && (
          <OfflineSalesCard count={offlineCount} days={offlineDays} sales={offlineSales} currency={currency} timeZone={timeZone} />
        )}

        {loyalty && <LoyaltyStatsCard stats={loyalty} />}

        {/* A one-day "by day" chart is just a single full-width bar — skip it
            for Today; the busiest-hours chart below covers today's shape. */}
        {period !== "today" && (
          <div className="tt-section">
            <div className="tt-section-head">
              <h3 className="tt-serif tt-m-0">
                {t("analytics.revenueByDay")}
              </h3>
            </div>
            {data.revenue === 0 ? (
              <p className="tt-muted tt-text-13">
                {t("analytics.noSales")}
              </p>
            ) : (
              <>
                <div className="tt-bars tt-bars-days">
                  {data.byDay.map((d, i) => (
                    <div
                      key={i}
                      className="tt-bar-col"
                      title={`${d.label}: ${money(d.revenue)}`}
                    >
                      <div className="tt-bar-track">
                        <div
                          className="tt-bar-fill"
                          style={{ height: `${Math.round((d.revenue / maxDay) * 100)}%` }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
                {/* The days under the bars, in their own row: about seven of
                    them, each as wide as the bars it names. Inside thirty
                    bars on a phone every label was 5px wide and none could be
                    read; a week still gets one under every bar. */}
                <div
                  className="tt-bar-labels"
                  style={{ gridTemplateColumns: `repeat(${data.byDay.length}, minmax(0, 1fr))` }}
                >
                  {data.byDay.map((d, i) =>
                    i % dayStep === 0 ? (
                      <span
                        key={i}
                        className="tt-bar-label"
                        style={{ gridColumn: `${i + 1} / span ${Math.min(dayStep, data.byDay.length - i)}` }}
                      >
                        {d.label}
                      </span>
                    ) : null,
                  )}
                </div>
              </>
            )}
          </div>
        )}

        <div className="tt-section">
          <div className="tt-section-head">
            <h3 className="tt-serif tt-m-0">
              {t("analytics.mostSold")}
            </h3>
          </div>
          {data.topProducts.length === 0 ? (
            <p className="tt-muted tt-text-13">
              {t("analytics.nothingSold")}
            </p>
          ) : (
            <div className="tt-analytics-table">
              <div className="tt-analytics-tr tt-analytics-th" aria-hidden="true">
                <span>{t("analytics.product")}</span>
                <span className="tt-analytics-num">{t("analytics.sold")}</span>
                <span className="tt-analytics-num">{t("analytics.revenue")}</span>
              </div>
              {data.topProducts.map((p, i) => (
                <div key={i} className="tt-analytics-tr">
                  <span className="tt-staff-cell">
                    {p.emoji ? `${p.emoji} ` : ""}
                    <strong>{p.name}</strong>
                  </span>
                  <span className="tt-analytics-num">{p.qty}</span>
                  <span className="tt-analytics-num tt-accent">
                    {money(p.revenue)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="tt-section">
          <div className="tt-section-head">
            <h3 className="tt-serif tt-m-0">
              {t("analytics.busiestHours")}
            </h3>
            <span className="tt-muted tt-text-12">
              {t("analytics.ordersByTime")}
            </span>
          </div>
          {data.orderCount === 0 ? (
            <p className="tt-muted tt-text-13">
              {t("analytics.noOrdersPeriod")}
            </p>
          ) : (
            <div className="tt-bars tt-bars-hours">
              {data.byHour.map(h => (
                <div
                  key={h.hour}
                  className="tt-bar-col"
                  title={`${h.hour}:00 — ${t("analytics.ordersTip", { count: h.count })}`}
                >
                  <div className="tt-bar-track">
                    <div
                      className="tt-bar-fill"
                      style={{ height: `${Math.round((h.count / maxHour) * 100)}%` }}
                    />
                  </div>
                  {h.hour % 3 === 0 && <span className="tt-bar-label">{h.hour}</span>}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* What people liked, beside what sold. They are the same question
            asked twice, and the ratings had no screen anywhere: 157 stars in
            the database and nobody to see them. */}
        <div className="tt-section">
          <div className="tt-section-head">
            <h3 className="tt-serif tt-m-0">
              {t("analytics.rated")}
            </h3>
            <span className="tt-muted tt-text-12">
              {t("analytics.ratedHint")}
            </span>
          </div>
          {rated.length === 0 ? (
            <p className="tt-muted tt-text-13">
              {t("analytics.noRatings")}
            </p>
          ) : (
            <div className="tt-analytics-table">
              <div className="tt-analytics-tr tt-analytics-th">
                <span>{t("analytics.product")}</span>
                <span className="tt-analytics-num">{t("analytics.rating")}</span>
                <span className="tt-analytics-num">{t("analytics.votes")}</span>
              </div>
              {rated.map(r => (
                <div key={r.itemId} className="tt-analytics-tr">
                  <span className="tt-staff-cell">
                    {r.emoji ? `${r.emoji} ` : ""}
                    <strong>{r.name}</strong>
                  </span>
                  <span className="tt-rating-cell tt-accent">
                    <RatingIcon size={14} weight="fill" aria-hidden />
                    {r.avg.toFixed(1)}
                  </span>
                  <span className="tt-analytics-num">{r.count}</span>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* The history lived behind a tab on the orders board. It is searched
            by code when somebody asks about an order: that is lookup, not
            service. */}
        <OrderHistory restaurantId={restaurantId} currency={currency} canReturn />
      </div>
    </div>
  );
}

function Tile({
  label,
  value,
  accent,
}: {
  label: string;
  value: string;
  accent?: boolean;
}) {
  return (
    <div className="tt-analytics-tile">
      <strong className={accent ? "tt-text-success" : undefined}>{value}</strong>
      <span>{label}</span>
    </div>
  );
}
