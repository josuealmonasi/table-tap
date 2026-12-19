"use client";

import { useState } from "react";
import { Modal } from "@/components/ui/Modal.react-component";
import { formatMoney } from "@/lib/format";
import { useT } from "@/lib/i18n/context";
import type { SaldoDebt, SaldoRefundRequest, SaldoTopup } from "@/lib/saldo/refund-view";

export type SaldoRefundTarget = { topup: SaldoTopup } | { debt: SaldoDebt };
type Way = "stripe" | "cash" | "terminal";

interface SaldoRefundDialogProps {
  target: SaldoRefundTarget;
  busy: boolean;
  refusal: string | null;
  onClose: () => void;
  onSend: (request: SaldoRefundRequest) => void;
}

/** "120", "120.5" or "1,200.50" in cents; null for anything that is not an amount. */
function centsFrom(typed: string): number | null {
  const plain = typed.trim().replace(/,(?=\d{3}(?:\D|$))/g, "");
  return /^\d{1,7}(?:\.\d{1,2})?$/.test(plain) ? Math.round(Number(plain) * 100) : null;
}

/** Give part or all of a top-up back the way it came in, or settle one refund Stripe could not make. */
export default function SaldoRefundDialog({ target, busy, refusal, onClose, onSend }: SaldoRefundDialogProps) {
  const t = useT();
  const topup = "topup" in target ? target.topup : null;
  const limit = topup ? topup.leftCents : (target as { debt: SaldoDebt }).debt.amountCents;
  const [typed, setTyped] = useState((limit / 100).toFixed(2));
  const [way, setWay] = useState<Way>(topup && topup.rail !== "stripe_checkout" ? topup.rail : "stripe");
  const [reference, setReference] = useState("");

  const cents = topup ? centsFrom(typed) : limit;
  const money = (value: number): string => formatMoney(value / 100, "MXN");
  const tooMuch = cents !== null && cents > limit;
  const ref = reference.trim();
  const ready = cents !== null && cents > 0 && !tooMuch && (way !== "terminal" || (ref.length >= 4 && ref.length <= 100));

  function send(): void {
    if (!ready || cents === null) return;
    const terminal = way === "terminal" ? { terminalRef: ref } : undefined;
    const key = crypto.randomUUID();
    onSend("topup" in target
      ? { path: "/api/saldo/refund", amountCents: cents, body: { fundingId: target.topup.fundingId, amountCents: cents, ...terminal, key } }
      : { path: "/api/saldo/refund/settle", amountCents: cents,
        body: { kind: target.debt.kind, id: target.debt.id, action: way === "stripe" ? "retry" : way, ...terminal, key } });
  }

  return (
    <Modal open onClose={() => { if (!busy) onClose(); }} maxWidth={460} title={t(topup ? "saldoRefund.giveTitle" : "saldoRefund.settleTitle")}>
      <form className="tt-saldo-spend" onSubmit={e => { e.preventDefault(); if (!busy) send(); }}>
        {topup ? (
          <label className="tt-field" htmlFor="saldo-refund-amount">
            {t("saldoRefund.amount", { amount: money(limit) })}
            <input id="saldo-refund-amount" className="tt-input" inputMode="decimal" autoComplete="off" value={typed} disabled={busy}
              onChange={e => setTyped(e.target.value)} />
          </label>
        ) : (
          <label className="tt-field" htmlFor="saldo-refund-way">
            {t("saldoRefund.way")}
            <select id="saldo-refund-way" className="tt-input" value={way} disabled={busy} onChange={e => setWay(e.target.value as Way)}>
              <option value="stripe">{t("saldoRefund.wayStripe")}</option>
              <option value="cash">{t("saldoRefund.wayCash")}</option>
              <option value="terminal">{t("saldoRefund.wayTerminal")}</option>
            </select>
          </label>
        )}
        {tooMuch && <p role="alert" className="tt-field-error">{t("saldoRefund.tooMuch", { amount: money(limit) })}</p>}
        <p className="tt-muted">{t(`saldoRefund.how.${way}`)}</p>
        {way === "terminal" && (
          <label className="tt-field" htmlFor="saldo-refund-ref">
            {t("saldoRefund.reference")}
            <input id="saldo-refund-ref" className="tt-input" autoComplete="off" value={reference} disabled={busy}
              onChange={e => setReference(e.target.value)} />
          </label>
        )}
        {refusal && <p role="alert" className="tt-field-error">{refusal}</p>}
        <button type="submit" className="tt-btn tt-btn-primary tt-btn-lg tt-w-full" disabled={busy || !ready}>
          {busy ? t("common.loading") : t("saldoRefund.give", { amount: money(ready && cents !== null ? cents : limit) })}
        </button>
      </form>
    </Modal>
  );
}
