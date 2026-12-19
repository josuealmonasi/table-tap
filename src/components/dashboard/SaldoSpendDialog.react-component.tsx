"use client";

import { useEffect } from "react";
import CashChange from "@/components/dashboard/CashChange.react-component";
import QrScanner from "@/components/dashboard/QrScanner.react-component";
import { Modal } from "@/components/ui/Modal.react-component";
import { useSaldoSpend, type SaldoSpendInput } from "@/hooks/useSaldoSpend";
import { formatMoney } from "@/lib/format";
import { useT } from "@/lib/i18n/context";
import { codeFromScan, normalizeCode } from "@/lib/loyalty/code";

/** Staff take a payment with Saldo, at the till or on a bill. The card's code stays in this screen's state. */
export default function SaldoSpendDialog(input: SaldoSpendInput) {
  const t = useT();
  const s = useSaldoSpend(input);
  const { quote, busy, unconfirmed } = s;
  const money = (cents: number): string => formatMoney(cents / 100, input.currency);
  const step = quote ? "saldo-confirm" : "saldo-card-code";

  useEffect(() => {
    if (input.open) document.getElementById(step)?.focus();
  }, [input.open, step]);

  const needsRef = Boolean(quote && quote.restCents > 0 && s.tender === "card" && !s.terminalRef.trim());
  return (
    <Modal open={input.open} onClose={() => { if (!busy) void s.release("close"); }} maxWidth={460} title={t("saldoSpend.title")}>
      {!quote ? (
        <div className="tt-saldo-spend">
          <label className="tt-field" htmlFor="saldo-card-code">
            {t("saldoSpend.code")}
            <input id="saldo-card-code" className="tt-input" autoComplete="off" spellCheck={false} value={s.code}
              onChange={e => s.setCode(normalizeCode(e.target.value) ?? e.target.value)} />
          </label>
          <QrScanner label={t("loyaltyAdmin.scan")} title={t("saldoSpend.title")} hint={t("loyaltyAdmin.scanning")} noCamera={t("loyalty.noCamera")}
            onRead={raw => {
              const scanned = codeFromScan(raw);
              if (!scanned) return "keep-looking";
              s.setCode(scanned);
              return "taken";
            }} />
          {s.error && <p role="alert" className="tt-field-error">{s.error}</p>}
          <button type="button" className="tt-btn tt-btn-primary tt-btn-lg tt-w-full" disabled={busy || !s.code.trim()} onClick={() => void s.requestQuote()}>
            {busy ? t("common.loading") : t("saldoSpend.quote")}
          </button>
        </div>
      ) : (
        <div className="tt-saldo-spend">
          <dl className="tt-saldo-figures">
            <div><dt>{t("saldoSpend.pays")}</dt><dd>{money(quote.saldoCents)}</dd></div>
            <div><dt>{t("saldoSpend.left")}</dt><dd>{money(quote.restCents)}</dd></div>
          </dl>
          {quote.restCents > 0 && (
            <label className="tt-field" htmlFor="saldo-tender">
              {t("saldoSpend.tender")}
              <select id="saldo-tender" className="tt-input" value={s.tender} disabled={busy || unconfirmed}
                onChange={e => s.setTender(e.target.value === "card" ? "card" : "cash")}>
                <option value="cash">{t("till.cash")}</option>
                <option value="card">{t("till.card")}</option>
              </select>
            </label>
          )}
          {quote.restCents > 0 && s.tender === "cash" && <CashChange amount={quote.restCents / 100} currency={input.currency} />}
          {quote.restCents > 0 && s.tender === "card" && (
            <label className="tt-field" htmlFor="saldo-terminal-ref">
              {t("saldoSpend.terminalFirst", { amount: money(quote.restCents) })}
              <input id="saldo-terminal-ref" className="tt-input" value={s.terminalRef} disabled={busy || unconfirmed}
                onChange={e => s.setTerminalRef(e.target.value)} />
            </label>
          )}
          <p className="tt-muted tt-m-0">{t("saldoSpend.expires")}</p>
          {s.error && <p role="alert" className="tt-field-error">{s.error}</p>}
          <button type="button" id="saldo-confirm" className="tt-btn tt-btn-primary tt-btn-lg tt-w-full"
            disabled={busy || needsRef || (s.expired && !unconfirmed)} onClick={() => void s.collect()}>
            {busy ? t("common.loading") : t(unconfirmed ? "saldoSpend.retry" : "saldoSpend.confirm")}
          </button>
          <button type="button" className="tt-btn tt-btn-outline tt-btn-lg tt-w-full" disabled={busy} onClick={() => void s.release("again")}>
            {t("saldoSpend.otherCard")}
          </button>
        </div>
      )}
    </Modal>
  );
}
