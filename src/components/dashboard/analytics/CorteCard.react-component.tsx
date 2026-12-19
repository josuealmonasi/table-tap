"use client";

import { useT } from "@/lib/i18n/context";
import { formatMoney } from "@/lib/format";
import { otherCurrencyLines } from "@/lib/other-currency";
import { escapeHtml } from "@/lib/html";
import { hasCorteActivity, type Corte } from "@/lib/corte";
import type { ShiftView } from "@/lib/cash-shift";
import ShiftBlock from "@/components/dashboard/cash/ShiftBlock.react-component";
import { corteShiftRows } from "@/lib/corte-print";
import { SEP } from "@/lib/separator";

/**
 * The register close, as a manager reads it and as they print it.
 *
 * Per person, because a drawer is counted by whoever filled it and a single
 * day total cannot say which one is short. Cash is called out on every line:
 * it is the only part that has to physically match.
 *
 * What never arrived — written off, discounted — sits underneath rather than
 * being netted off. Subtracting it would hide the two numbers a manager most
 * wants to see on a bad night.
 */
export default function CorteCard({
  corte,
  shifts,
  currency,
  restaurantName,
  day,
  timeZone,
}: {
  corte: Corte;
  /** Today's shifts at the cash drawer, oldest first. */
  shifts: ShiftView[];
  currency: string;
  restaurantName: string;
  day: string;
  timeZone: string;
}) {
  const t = useT();
  const money = (n: number) => formatMoney(n, currency);
  const hasActivity = hasCorteActivity(corte);
  // Below zero on a day that only gave balance back: hidden, the row would not add up.
  const hasSaldo = corte.totals.saldo !== 0 || corte.people.some(p => p.saldo !== 0);

  /** A sheet somebody can sign. Same approach as the QR cards. */
  function print(): void {
    const rows = corte.people
      .map(
        p =>
          `<tr><td>${escapeHtml(p.actor)}</td><td>${p.count}</td>` +
          `<td>${money(p.cash)}</td><td>${money(p.card)}</td>${hasSaldo ? `<td>${money(p.saldo)}</td>` : ""}<td><b>${money(p.total)}</b></td></tr>`,
      )
      .join("");
    const w = window.open("", "_blank", "width=720,height=900");
    if (!w) return;
    w.document.write(
      `<!doctype html><title>${escapeHtml(t("corte.title"))}</title>` +
        `<body style="font-family:system-ui,sans-serif;padding:28px;color:#111113">` +
        `<h1 style="margin:0;font-size:20px">${escapeHtml(t("corte.title"))}</h1>` +
        `<p style="margin:4px 0 18px;color:#70707a">${escapeHtml(restaurantName)}${SEP}${escapeHtml(day)}</p>` +
        // The drawer first, a shift per line: what each was expected to hold,
        // what was counted, and the difference. Each shift prints its own
        // handover sheet with the detail.
        (shifts.length
          ? `<table style="font-size:14px;margin-bottom:18px;border-collapse:collapse">` +
            `<tr style="text-align:left;color:#70707a"><th style="padding:2px 18px 4px 0">${escapeHtml(t("corte.drawer"))}</th>` +
            `<th style="padding:2px 18px 4px 0">${escapeHtml(t("corte.expected"))}</th><th style="padding:2px 18px 4px 0">${escapeHtml(t("shift.countedLabel"))}</th>` +
            `<th style="padding:2px 0 4px">${escapeHtml(t("shift.difference"))}</th></tr>` +
            corteShiftRows(shifts, currency, t) +
            `</table>`
          : "") +
        `<table style="width:100%;border-collapse:collapse;font-size:14px">` +
        `<thead><tr style="text-align:left;border-bottom:1px solid #e6e6e9">` +
        `<th>${escapeHtml(t("corte.who"))}</th><th>${escapeHtml(t("corte.count"))}</th>` +
        `<th>${escapeHtml(t("till.cash"))}</th><th>${escapeHtml(t("till.card"))}</th>` +
        (hasSaldo ? `<th>${escapeHtml(t("till.saldo"))}</th>` : "") +
        `<th>${escapeHtml(t("corte.total"))}</th></tr></thead>` +
        `<tbody>${rows}</tbody>` +
        `<tfoot><tr style="border-top:2px solid #111113;font-weight:700">` +
        `<td>${escapeHtml(t("corte.total"))}</td><td>${corte.totals.count}</td>` +
        `<td>${money(corte.totals.cash)}</td><td>${money(corte.totals.card)}</td>` +
        (hasSaldo ? `<td>${money(corte.totals.saldo)}</td>` : "") +
        `<td>${money(corte.totals.total)}</td></tr></tfoot></table>` +
        `<p style="margin-top:20px;font-size:14px">` +
        (corte.online !== 0
          ? `${escapeHtml(t("corte.online"))}: ${money(corte.online)} &nbsp;·&nbsp; `
          : "") +
        (corte.onlineSaldo !== 0 ? `${escapeHtml(t("corte.onlineSaldo"))}: ${money(corte.onlineSaldo)} &nbsp;·&nbsp; ` : "") +
        `${escapeHtml(t("corte.writtenOff"))}: ${money(corte.writtenOff)}` +
        ` &nbsp;·&nbsp; ${escapeHtml(t("corte.discounted"))}: ${money(corte.discounted)}` +
        (corte.refunded > 0
          ? ` &nbsp;·&nbsp; ${escapeHtml(t("corte.refunded"))}: ${money(corte.refunded)}`
          : "") +
        (corte.onAccount > 0
          ? ` &nbsp;·&nbsp; ${escapeHtml(t("corte.onAccount"))}: ${money(corte.onAccount)}`
          : "") +
        (corte.accountsOwed > 0
          ? ` &nbsp;·&nbsp; ${escapeHtml(t("corte.accountsOwed"))}: ${money(corte.accountsOwed)}`
          : "") +
        `</p>` +
        otherCurrencyLines(corte.otherCurrencies, t, formatMoney).map(line => `<p>${escapeHtml(line)}</p>`).join("") +
        (corte.unverifiedAdjustments > 0
          ? `<p>${escapeHtml(t("corte.unverified", { count: corte.unverifiedAdjustments }))}</p>` : "") +
        `<p style="margin-top:44px;font-size:13px;color:#70707a">${escapeHtml(t("corte.signature"))}</p>` +
        `<div style="margin-top:34px;border-top:1px solid #111113;width:260px"></div>` +
        `</body>`,
    );
    w.document.close();
    w.focus();
    w.print();
  }

  return (
    <div className="tt-section">
      <div className="tt-section-head">
        <h3 className="tt-serif tt-m-0">
          {t("corte.title")}
        </h3>
        {(hasActivity || shifts.length > 0) && (
          <button className="tt-btn tt-btn-ghost tt-btn-sm" onClick={print}>
            {t("corte.print")}
          </button>
        )}
      </div>
      <p className="tt-muted tt-text-13 tt-mt-0">
        {t("corte.hint")}
      </p>

      <ShiftBlock shifts={shifts} currency={currency} timeZone={timeZone} restaurantName={restaurantName} />

      {!hasActivity ? (
        <p className="tt-muted tt-text-13 tt-m-0">
          {t("corte.empty")}
        </p>
      ) : (
        <>
          {/* Laid out as the sum it is: one column per figure, every number
              right-aligned on the same edge, and the total ruled underneath the
              column it adds up. Reading a corte means running your eye down a
              column, which a row of inline labels does not let you do. The
              screen matches the printed sheet for the same reason. */}
          {/* A day where every diner paid online fills no drawer at all: there
              is nobody to list, but there is still money to report, so the
              table steps aside rather than showing a row of zeros. */}
          {corte.people.length > 0 && (
          <div className="tt-corte-scroll">
            <div className="tt-corte-table" role="table" style={{ gridTemplateColumns: hasSaldo ? undefined : "minmax(150px, 1fr) auto auto auto auto", minWidth: hasSaldo ? undefined : 460 }}>
              <div className="tt-corte-head" role="row">
                <span role="columnheader">{t("corte.who")}</span>
                <span role="columnheader">{t("corte.count")}</span>
                <span role="columnheader">{t("till.cash")}</span>
                <span role="columnheader">{t("till.card")}</span>
                {hasSaldo && <span role="columnheader">{t("till.saldo")}</span>}
                <span role="columnheader">{t("corte.total")}</span>
              </div>

              {corte.people.map(p => (
                <div key={p.actor} className="tt-corte-row" role="row">
                  <span className="tt-corte-who">{p.actor}</span>
                  <span>{p.count}</span>
                  <span>{money(p.cash)}</span>
                  <span>{money(p.card)}</span>
                  {hasSaldo && <span>{money(p.saldo)}</span>}
                  <strong>{money(p.total)}</strong>
                </div>
              ))}

              <div className="tt-corte-sum" role="row">
                <strong>{t("corte.total")}</strong>
                <strong>{corte.totals.count}</strong>
                <strong>{money(corte.totals.cash)}</strong>
                <strong>{money(corte.totals.card)}</strong>
                {hasSaldo && <strong>{money(corte.totals.saldo)}</strong>}
                <strong>{money(corte.totals.total)}</strong>
              </div>
            </div>
          </div>
          )}

          {/* Underneath, not netted off: subtracting what never arrived would
              hide the two numbers a manager most wants on a bad night. */}
          <div className="tt-corte-foot">
            {corte.online !== 0 && (
              <span className="tt-muted">
                {t("corte.online")} <strong>{money(corte.online)}</strong>
              </span>
            )}
            {corte.onlineSaldo !== 0 && <span className="tt-muted">{t("corte.onlineSaldo")} <strong>{money(corte.onlineSaldo)}</strong></span>}
            <span className="tt-muted">
              {t("corte.writtenOff")} <strong>{money(corte.writtenOff)}</strong>
            </span>
            <span className="tt-muted">
              {t("corte.discounted")} <strong>{money(corte.discounted)}</strong>
            </span>
            {/* Money that DID arrive and was given back. Already taken out of
                the drawer of whoever took it — shown here so a line that reads
                lower than its payments reads lower for a reason. */}
            {corte.onAccount > 0 && (
              <span className="tt-muted">
                {t("corte.onAccount")} <strong>{money(corte.onAccount)}</strong>
              </span>
            )}
            {corte.accountsOwed > 0 && (
              <span className="tt-muted">
                {t("corte.accountsOwed")} <strong>{money(corte.accountsOwed)}</strong>
              </span>
            )}
            {/* An old currency's debt collected today: in a drawer, in no total. */}
            {otherCurrencyLines(corte.otherCurrencies, t, formatMoney).map(line => (
              <span key={line} className="tt-muted">{line}</span>
            ))}
            {corte.refunded > 0 && (
              <span className="tt-muted">
                {t("corte.refunded")} <strong>{money(corte.refunded)}</strong>
              </span>
            )}
          </div>
          {corte.unverifiedAdjustments > 0 && <p className="tt-muted">
            {t("corte.unverified", { count: corte.unverifiedAdjustments })}
          </p>}
        </>
      )}
    </div>
  );
}
