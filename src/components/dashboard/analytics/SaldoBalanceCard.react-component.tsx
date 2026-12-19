"use client";

import { useState } from "react";
import { dateLocale, formatMoney } from "@/lib/format";
import { useLocale, useT } from "@/lib/i18n/context";
import { moveTotal, SALDO_MOVES, type SaldoBalanceReport } from "@/lib/saldo/balance-report";

interface SaldoBalanceCardProps {
  /** The period the charts are showing. */
  report: SaldoBalanceReport;
  /** Months that can be downloaded, newest first. */
  months: string[];
}

/** What the restaurant owes its customers in prepaid balance: before, what moved, and now. */
export default function SaldoBalanceCard({ report, months }: SaldoBalanceCardProps) {
  const t = useT();
  const { locale } = useLocale();
  const [month, setMonth] = useState(months[0]);
  const money = (cents: number): string => formatMoney(cents / 100, "MXN");
  const monthName = (key: string): string => new Date(`${key}-15T12:00:00Z`)
    .toLocaleDateString(dateLocale(locale), { month: "long", year: "numeric", timeZone: "UTC" });
  const bonus = report.closing_cents - report.closing_paid_cents;

  return (
    <section className="tt-section" aria-label={t("saldoReport.title")}>
      <h3 className="tt-serif tt-m-0">{t("saldoReport.title")}</h3>
      <p className="tt-muted tt-costs-hint">{t("saldoReport.hint")}</p>
      <dl className="tt-saldo-figures tt-mt-3 tt-mb-4">
        <div><dt>{t("saldoReport.opening")}</dt><dd>{money(report.opening_cents)}</dd></div>
        {SALDO_MOVES.filter(move => moveTotal(report, move) !== 0).map(move => (
          <div key={move}><dt>{t(`saldoReport.${move}`)}</dt><dd>{money(moveTotal(report, move))}</dd></div>
        ))}
        <div><dt><strong>{t("saldoReport.closing")}</strong></dt><dd><strong>{money(report.closing_cents)}</strong></dd></div>
        {bonus !== 0 && <div><dt className="tt-muted">{t("saldoReport.ofWhichBonus")}</dt><dd className="tt-muted">{money(bonus)}</dd></div>}
        {report.owed_now_cents > 0 && <div><dt>{t("saldoReport.owed")}</dt><dd>{money(report.owed_now_cents)}</dd></div>}
      </dl>
      <div className="tt-costs-fee-form">
        <label className="tt-field">
          <span className="tt-mod-label">{t("saldoReport.month")}</span>
          <select className="tt-input" value={month} onChange={e => setMonth(e.target.value)}>
            {months.map(key => <option key={key} value={key}>{monthName(key)}</option>)}
          </select>
        </label>
        <a className="tt-btn tt-btn-outline" href={`/api/saldo/report?month=${month}`} download>{t("saldoReport.download")}</a>
      </div>
    </section>
  );
}
