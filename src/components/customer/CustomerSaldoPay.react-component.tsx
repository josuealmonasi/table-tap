"use client";

import { useEffect, useRef, useState } from "react";
import { Modal } from "@/components/ui/Modal.react-component";
import { useToast } from "@/components/ui/Toast.react-component";
import QrScanner from "@/components/dashboard/QrScanner.react-component";
import { formatMoney } from "@/lib/format";
import { useT } from "@/lib/i18n/context";
import { codeFromScan, normalizeCode } from "@/lib/loyalty/code";
import { savedCardCode } from "@/lib/saldo/device-code";
import { forgetAttempt, recallAttempt, rememberAttempt, type DinerAttempt } from "@/lib/saldo/diner-attempt";
import { spendOutcome } from "@/lib/saldo/spend-outcome";

interface CustomerSaldoPayProps {
  open: boolean;
  onClose: () => void;
  restaurantId: string;
  tableId: string;
  sessionId: string | null;
  currency: string;
  /** The whole orders being paid, and what they come to on this screen. */
  orderIds: string[];
  amountCents: number;
  /** Every order the table still owes, whatever is selected. */
  owedIds: string[];
  /** Saldo was used, or refused: the bill on screen may be old. */
  onSettled: () => void;
  /** A payment was sent and nobody knows how it ended. */
  onUnknownChange: (unknown: boolean) => void;
  /** Absent where this bill cannot be paid by card. */
  onPayCard?: () => void;
  onPayAtTable: () => void;
}

/**
 * A diner pays the selected orders with their visit card's balance.
 *
 * An attempt with no answer may have been recorded, so it is kept on the phone
 * (never with the card code) and only the same attempt can be sent again. It
 * ends with an answer, or when the bill stops owing its orders.
 */
export default function CustomerSaldoPay({
  open, onClose, restaurantId, tableId, sessionId, currency, orderIds, amountCents, owedIds,
  onSettled, onUnknownChange, onPayCard, onPayAtTable,
}: CustomerSaldoPayProps) {
  const t = useT();
  const toast = useToast();
  const [code, setCode] = useState("");
  const [pending, setPending] = useState<DinerAttempt | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [short, setShort] = useState(false);
  const [doneText, setDoneText] = useState("");
  const sending = useRef(false);

  useEffect(() => { setPending(recallAttempt(restaurantId, tableId)); }, [restaurantId, tableId]);
  const unknown = Boolean(pending);
  useEffect(() => { onUnknownChange(unknown); }, [unknown, onUnknownChange]);

  // A payment settles all its orders at once. With none of them owed there is
  // nothing left to ask about, and the next party must not inherit the doubt.
  const resolved = Boolean(pending) && !busy && !pending!.orderIds.some(id => owedIds.includes(id));
  useEffect(() => {
    if (!resolved) return;
    forgetAttempt(restaurantId, tableId);
    setPending(null);
    setDoneText(t("customerSaldo.recovered"));
  }, [resolved, restaurantId, tableId, t]);

  // Each opening starts clean: the last one may have paid, or been refused.
  useEffect(() => {
    if (!open) return;
    setError(""); setShort(false); setDoneText("");
    let cancelled = false;
    void savedCardCode(restaurantId).then(saved => {
      if (!cancelled && saved) setCode(current => current || saved);
    });
    return () => { cancelled = true; };
  }, [open, restaurantId]);

  function changeCode(next: string): void {
    setCode(normalizeCode(next) ?? next);
    setShort(false); setError("");
  }

  async function pay(): Promise<void> {
    if (sending.current || !code) return;
    const resent = Boolean(pending);
    const attempt = pending ?? { key: crypto.randomUUID(), orderIds, maxCents: amountCents };
    sending.current = true;
    setBusy(true); setError("");
    // Kept before it is sent: a phone that dies mid-request must remember it.
    rememberAttempt(restaurantId, tableId, attempt);
    try {
      const response = await fetch("/api/saldo/pay", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ restaurantId, tableId, sessionId, orderIds: attempt.orderIds, code,
          maxCents: attempt.maxCents, key: attempt.key }),
      });
      const data = await response.json().catch(() => null);
      const outcome = spendOutcome(response.status, data ?? {}, resent, t("done.networkError"));
      if (outcome.state === "unknown" || (outcome.state === "paid" && data?.ok !== true)) {
        setPending(attempt);
        return;
      }
      forgetAttempt(restaurantId, tableId);
      setPending(null);
      if (outcome.state === "refused") {
        setShort(outcome.refusal === "online_mixed");
        setError(outcome.refusal === "online_mixed" ? t("customerSaldo.mixed")
          : outcome.refusal === "tip_tender" ? t("customerSaldo.tip") : outcome.error);
      } else {
        const left = outcome.remainingCents === null ? ""
          : ` ${t("customerSaldo.left", { amount: formatMoney(outcome.remainingCents / 100, currency) })}`;
        setDoneText(`${t("customerSaldo.paid")}${left}`);
        // The bill closes with its last order, and this window with it.
        toast(`${t("customerSaldo.paid")}${left}`);
      }
      onSettled();
    } catch {
      setPending(attempt);
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  const amount = formatMoney((pending?.maxCents ?? amountCents) / 100, currency);
  return (
    <Modal open={open} onClose={onClose} maxWidth={460} title={t("customerSaldo.title")}>
      <div className="tt-saldo-spend">
        {doneText ? (
          <>
            <p role="status">{doneText}</p>
            <button type="button" className="tt-btn tt-btn-primary tt-btn-lg tt-w-full" onClick={onClose}>
              {t("customerSaldo.back")}
            </button>
          </>
        ) : (
          <>
            <dl className="tt-saldo-figures">
              <div><dt>{t("customerSaldo.amount")}</dt><dd>{amount}</dd></div>
            </dl>
            <label className="tt-field" htmlFor="customer-saldo-code">
              {t("customerSaldo.code")}
              <input id="customer-saldo-code" className="tt-input" autoComplete="off" autoCapitalize="characters"
                spellCheck={false} disabled={busy} value={code} onChange={event => changeCode(event.target.value)} />
            </label>
            <QrScanner label={t("loyaltyAdmin.scan")} title={t("customerSaldo.title")} hint={t("loyaltyAdmin.scanning")}
              noCamera={t("loyalty.noCamera")} onRead={raw => {
                const scanned = codeFromScan(raw);
                if (!scanned) return "keep-looking";
                changeCode(scanned);
                return "taken";
              }} />
            {unknown && !busy && <p role="status">{t("customerSaldo.unknown")}</p>}
            {error && <p role="alert" className="tt-field-error">{error}</p>}
            {short ? (
              <>
                <p className="tt-muted">{t(onPayCard ? "customerSaldo.options" : "customerSaldo.optionStaff")}</p>
                {onPayCard && (
                  <button type="button" className="tt-btn tt-btn-primary tt-btn-lg tt-w-full"
                    onClick={() => { onClose(); onPayCard(); }}>{t("bill.payNow")}</button>
                )}
                <button type="button" className={`tt-btn ${onPayCard ? "tt-btn-outline" : "tt-btn-primary"} tt-btn-lg tt-w-full`}
                  onClick={() => { onClose(); onPayAtTable(); }}>{t("bill.payAtTable")}</button>
              </>
            ) : (
              <button type="button" className="tt-btn tt-btn-primary tt-btn-lg tt-w-full"
                disabled={busy || !code} onClick={() => void pay()}>
                {unknown && !busy ? t("customerSaldo.retry") : t("customerSaldo.confirm", { amount })}
              </button>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}
