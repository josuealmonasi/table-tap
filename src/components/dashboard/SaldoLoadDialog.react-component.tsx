"use client";

import { useState } from "react";
import QrScanner from "@/components/dashboard/QrScanner.react-component";
import { Modal } from "@/components/ui/Modal.react-component";
import { useSaldoLoad } from "@/hooks/useSaldoLoad";
import { formatMoney } from "@/lib/format";
import { useT } from "@/lib/i18n/context";
import { codeFromScan, normalizeCode } from "@/lib/loyalty/code";
import { centsFrom } from "@/lib/saldo/typed-amount";

export interface SaldoTerms {
  version: string;
  text: string;
}

interface SaldoLoadDialogProps {
  /** The exact text the customer accepts, and the version it is recorded under. */
  terms: SaldoTerms;
  /** `credited` once a top-up went through. */
  onClose: (credited: boolean) => void;
}

/** A top-up taken at the till: the card, the amount, how it was paid, and the customer's yes to the terms. */
export default function SaldoLoadDialog({ terms, onClose }: SaldoLoadDialogProps) {
  const t = useT();
  const { busy, refusal, unanswered, loaded, send, again } = useSaldoLoad();
  const [typedCode, setTypedCode] = useState("");
  const [typedAmount, setTypedAmount] = useState("");
  const [rail, setRail] = useState<"cash" | "terminal">("cash");
  const [reference, setReference] = useState("");
  const [accepted, setAccepted] = useState(false);

  const code = normalizeCode(typedCode);
  const cents = centsFrom(typedAmount);
  const ref = reference.trim();
  const ready = code !== null && cents !== null && cents >= 100 && accepted && (rail === "cash" || (ref.length >= 4 && ref.length <= 100));
  // What was sent cannot be edited while nobody knows whether it went through.
  const fixed = busy || unanswered;
  // Sent again and turned away before anyone looked for the first try: sending
  // it once more may never answer, so the cashier can leave and check instead.
  const stuck = unanswered && !busy && refusal !== null;
  const money = (value: number): string => formatMoney(value / 100, "MXN");

  function submit(e: React.FormEvent): void {
    e.preventDefault();
    if (unanswered) { void again(); return; }
    if (!ready || code === null || cents === null) return;
    void send({ code, amountCents: cents, rail, ...(rail === "terminal" && { terminalRef: ref }), termsVersion: terms.version });
  }

  if (loaded) {
    return (
      <Modal open onClose={() => onClose(true)} maxWidth={460} title={t("saldoLoad.doneTitle")}>
        <div className="tt-saldo-spend">
          <p role="status"><strong>{t("saldoLoad.done", { amount: money(loaded.amountCents) })}</strong></p>
          {loaded.folio !== null && <p>{t("saldoLoad.folio", { folio: String(loaded.folio) })}</p>}
          <p className="tt-muted">{t("saldoLoad.keepFolio")}</p>
          <button type="button" className="tt-btn tt-btn-primary tt-btn-lg tt-w-full" onClick={() => onClose(true)}>{t("menu.close")}</button>
        </div>
      </Modal>
    );
  }

  return (
    <Modal open onClose={() => { if (!fixed) onClose(false); }} maxWidth={460} title={t("saldoLoad.title")}>
      <form className="tt-saldo-spend" onSubmit={submit}>
        <label className="tt-field" htmlFor="saldo-load-code">
          {t("saldoSpend.code")}
          <input id="saldo-load-code" className="tt-input" autoComplete="off" spellCheck={false} value={typedCode} disabled={fixed}
            onChange={e => setTypedCode(e.target.value)} />
        </label>
        {!fixed && (
          <QrScanner label={t("loyaltyAdmin.scan")} title={t("saldoLoad.title")} hint={t("loyaltyAdmin.scanning")} noCamera={t("loyalty.noCamera")}
            onRead={raw => {
              const scanned = codeFromScan(raw);
              if (!scanned) return "keep-looking";
              setTypedCode(scanned);
              return "taken";
            }} />
        )}
        <label className="tt-field" htmlFor="saldo-load-amount">
          {t("saldoLoad.amount")}
          <input id="saldo-load-amount" className="tt-input" inputMode="decimal" autoComplete="off" value={typedAmount} disabled={fixed}
            onChange={e => setTypedAmount(e.target.value)} />
        </label>
        <label className="tt-field" htmlFor="saldo-load-rail">
          {t("saldoLoad.rail")}
          <select id="saldo-load-rail" className="tt-input" value={rail} disabled={fixed}
            onChange={e => setRail(e.target.value === "terminal" ? "terminal" : "cash")}>
            <option value="cash">{t("till.cash")}</option>
            <option value="terminal">{t("saldoLoad.terminal")}</option>
          </select>
        </label>
        {rail === "terminal" && (
          <label className="tt-field" htmlFor="saldo-load-ref">
            {t("saldoLoad.reference")}
            <input id="saldo-load-ref" className="tt-input" autoComplete="off" value={reference} disabled={fixed}
              onChange={e => setReference(e.target.value)} />
          </label>
        )}
        <div className="tt-saldo-terms" tabIndex={0} role="region" aria-label={t("saldoLoad.terms")}>{terms.text}</div>
        <label className="tt-check">
          <input type="checkbox" checked={accepted} disabled={fixed} onChange={e => setAccepted(e.target.checked)} />
          <span>{t("saldoLoad.accepted")}</span>
        </label>
        {refusal && <p role="alert" className="tt-field-error">{refusal}</p>}
        {unanswered && !busy && <p role="alert" className="tt-field-error">{t(stuck ? "saldoLoad.checkFirst" : "saldoLoad.unanswered")}</p>}
        <button type="submit" className="tt-btn tt-btn-primary tt-btn-lg tt-w-full" disabled={busy || (!unanswered && !ready)}>
          {busy ? t("common.loading") : unanswered ? t("saldoLoad.again") : t("saldoLoad.give", { amount: money(cents ?? 0) })}
        </button>
        {stuck && (
          <button type="button" className="tt-btn tt-btn-outline tt-btn-lg tt-w-full" onClick={() => onClose(true)}>{t("saldoLoad.leave")}</button>
        )}
      </form>
    </Modal>
  );
}
