"use client";

import { useState } from "react";
import QrScanner from "@/components/dashboard/QrScanner.react-component";
import SaldoRefundDialog, { type SaldoRefundTarget } from "@/components/dashboard/SaldoRefundDialog.react-component";
import { useSaldoRefunds } from "@/hooks/useSaldoRefunds";
import { dateLocale, formatMoney } from "@/lib/format";
import { useLocale, useT } from "@/lib/i18n/context";
import { codeFromScan, normalizeCode } from "@/lib/loyalty/code";
import { SEP } from "@/lib/separator";

interface SaldoRefundsProps {
  restaurantId: string;
  userId: string;
  timeZone: string;
}

const WAY_IN = { stripe_checkout: "saldoRefund.paidOnline", cash: "saldoRefund.paidCash", terminal: "saldoRefund.paidTerminal" } as const;

/**
 * Give a Saldo top-up back, and settle the refunds Stripe could not make.
 *
 * Owner and manager only: the page passes it to nobody else, and the routes
 * refuse them. Money already owed is listed without a card, because the
 * customer's card may be gone and the debt is not.
 */
export default function SaldoRefunds({ restaurantId, userId, timeZone }: SaldoRefundsProps) {
  const t = useT();
  const { locale } = useLocale();
  const refunds = useSaldoRefunds(restaurantId, userId);
  const { data, busy, unanswered } = refunds;
  const [typed, setTyped] = useState("");
  const [target, setTarget] = useState<SaldoRefundTarget | null>(null);

  const money = (cents: number): string => formatMoney(cents / 100, "MXN");
  const when = (iso: string): string => new Date(iso).toLocaleString(dateLocale(locale),
    { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone });
  const code = normalizeCode(typed);
  const account = data?.account;

  function look(wanted: string): void {
    setTyped("");
    void refunds.look(wanted);
  }

  return (
    <div className="tt-section">
      <div className="tt-section-head">
        <h3 className="tt-serif tt-m-0">{t("saldoRefund.title")}</h3>
        <span className="tt-muted tt-text-12">{t("saldoRefund.intro")}</span>
      </div>
      <div className="tt-saldo-spend tt-mb-3">
        {unanswered && (
          <div className="tt-bill-row tt-bill-approval">
            <div className="tt-bill-main">
              <strong className="tt-bill-name">{t("saldoRefund.unanswered", { amount: money(unanswered.amountCents) })}</strong>
              <span className="tt-muted tt-bill-sub">{t("saldoRefund.unansweredHint")}</span>
            </div>
            <div className="tt-bill-actions-row">
              <button type="button" className="tt-btn tt-btn-primary tt-btn-sm" disabled={busy} onClick={() => void refunds.send(unanswered)}>
                {busy ? t("common.loading") : t("saldoRefund.again")}
              </button>
            </div>
          </div>
        )}
        {refunds.refusal && !target && <p role="alert" className="tt-field-error">{refunds.refusal}</p>}
        <form className="tt-stamp-type-row" onSubmit={e => { e.preventDefault(); if (code) look(code); }}>
          <input className="tt-input" aria-label={t("saldoRefund.code")} placeholder={t("saldoRefund.code")} autoComplete="off" spellCheck={false}
            value={typed} onChange={e => setTyped(e.target.value)} />
          <button type="submit" className="tt-btn tt-btn-outline" disabled={!code}>{t("saldoRefund.look")}</button>
        </form>
        <div className="tt-bill-actions-row">
          <QrScanner label={t("loyaltyAdmin.scan")} title={t("saldoRefund.title")} hint={t("loyaltyAdmin.scanning")} noCamera={t("loyalty.noCamera")}
            onRead={raw => {
              const scanned = codeFromScan(raw);
              if (!scanned) return "keep-looking";
              look(scanned);
              return "taken";
            }} />
        </div>
        {refunds.readError && <p role="alert" className="tt-field-error">{refunds.readError}</p>}
        {account === null && <p className="tt-muted">{t("saldoRefund.noAccount")}</p>}
        {account && (
          <p>
            <strong>{t("saldoRefund.balance", { amount: money(account.availableCents) })}</strong>
            {account.frozen && `${SEP}${t("saldoRefund.frozen")}`}
            {account.topups.length === 0 && `${SEP}${t("saldoRefund.noTopups")}`}
          </p>
        )}
      </div>
      {account?.topups.map(row => (
        <div key={row.fundingId} className="tt-bill-row">
          <div className="tt-bill-main">
            <strong className="tt-bill-name">{money(row.amountCents)}{SEP}{t(WAY_IN[row.rail])}</strong>
            <span className="tt-muted tt-bill-sub">
              {when(row.createdAt)}{SEP}
              {row.leftCents > 0 ? t("saldoRefund.left", { amount: money(row.leftCents) }) : t("saldoRefund.nothingLeft")}
              {row.givenBackCents > 0 && `${SEP}${t("saldoRefund.givenBack", { amount: money(row.givenBackCents) })}`}
            </span>
          </div>
          {row.leftCents > 0 && (
            <div className="tt-bill-actions-row">
              <button type="button" className="tt-btn tt-btn-primary tt-btn-sm" disabled={busy || unanswered !== null} onClick={() => setTarget({ topup: row })}>
                {t("saldoRefund.open")}
              </button>
            </div>
          )}
        </div>
      ))}
      {account?.moreTopups && <p className="tt-muted tt-text-13">{t("saldoRefund.moreTopups")}</p>}
      {data !== null && data.debts.length > 0 && <h4 className="tt-serif">{t("saldoRefund.owed")}</h4>}
      {data?.debts.map(row => (
        <div key={`${row.kind}:${row.id}`} className="tt-bill-row tt-bill-approval">
          <div className="tt-bill-main">
            <strong className="tt-bill-name">{money(row.amountCents)}</strong>
            <span className="tt-muted tt-bill-sub">
              {t(row.kind === "refund" ? "saldoRefund.owedRefund" : "saldoRefund.owedTopup")}{SEP}{when(row.createdAt)}{SEP}
              {t(row.canSettle ? "saldoRefund.owedFailed" : "saldoRefund.owedWorking")}
            </span>
          </div>
          {row.canSettle && (
            <div className="tt-bill-actions-row">
              <button type="button" className="tt-btn tt-btn-primary tt-btn-sm" disabled={busy || unanswered !== null} onClick={() => setTarget({ debt: row })}>
                {t("saldoRefund.settle")}
              </button>
            </div>
          )}
        </div>
      ))}
      {data?.moreDebts && <p className="tt-muted tt-text-13">{t("saldoRefund.moreDebts")}</p>}
      {target && (
        <SaldoRefundDialog target={target} busy={busy} refusal={refunds.refusal}
          onClose={() => { refunds.clearRefusal(); setTarget(null); }}
          onSend={request => void refunds.send(request).then(close => { if (close) setTarget(null); })} />
      )}
    </div>
  );
}
