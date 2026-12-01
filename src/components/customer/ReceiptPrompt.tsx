"use client";

import { useRef, useState } from "react";
import type { ReceiptVersion } from "@/lib/receipt";
import { useT } from "@/lib/i18n/context";
import { Modal } from "@/components/ui/Modal";
import { EMAIL_MAX, isValidEmail } from "@/lib/email";
import ReceiptPrint from "./ReceiptPrint";
import PrivacyHint from "./PrivacyHint";
import { requestReceipt } from "@/lib/receipt-request";

/**
 * Offers a receipt by email or print/save, once, after paying.
 *
 * Easy to leave: the backdrop closes it, Escape closes it, and there is a
 * plain "no thanks" — somebody who has just paid is on their way out, and a
 * question they cannot dismiss is a question that gets remembered as an
 * annoyance rather than a service.
 *
 * The promise under the field is the whole design. An address given for a
 * receipt is given for a receipt: no account, no list, no second message. It
 * is written where the typing happens because that is where it is decided,
 * not in a policy nobody opens.
 */
interface ReceiptPromptProps {
  /** One order, or every order a table settled at once. */
  orderIds?: string[];
  /** A slot receipt confirms this payment, even if other parts are unpaid. */
  paymentId?: string;
  /** False when no mail provider is configured: only print/save is offered. */
  email?: boolean;
  open: boolean;
  onClose: () => void;
}

export default function ReceiptPrompt({ orderIds = [], paymentId, email: canEmail = true, open, onClose }: ReceiptPromptProps) {
  const t = useT();
  const target = paymentId ?? orderIds.join(",");
  const issued = useRef<{ target: string; version?: ReceiptVersion }>({ target });
  if (issued.current.target !== target) issued.current = { target };
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [sent, setSent] = useState(false);
  // Back from Stripe before its webhook: the payment is being confirmed.
  const [confirming, setConfirming] = useState(false);
  // Only complain once they have stopped typing something plausible: a red
  // line appearing on the first keystroke reads as being told off for typing.
  const [touched, setTouched] = useState(false);
  const valid = isValidEmail(email);
  const showInvalid = touched && email.trim().length > 0 && !valid;

  async function send(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    setBusy(true);
    setError("");
    const issuedCopy = issued.current;
    try {
      const answer = await requestReceipt(
        { orderIds, paymentId, email, version: issuedCopy.version },
        { onSettling: () => { if (issued.current === issuedCopy) setConfirming(true); } },
      );
      const data = answer.data;
      if (issued.current !== issuedCopy) return;
      setConfirming(false);
      if (!answer.ok) {
        setError(answer.stillSettling ? t("receipt.stillConfirming") : data.error ?? t("notice.generic"));
        setBusy(false);
        return;
      }
      if (data.version) issuedCopy.version = data.version as ReceiptVersion;
      setSent(true);
    } catch {
      setConfirming(false);
      setError(t("notice.network"));
      setBusy(false);
    }
  }

  return (
    <Modal open={open} onClose={onClose} maxWidth={400} label={t("receipt.askTitle")}>
      {!canEmail ? (
        <>
          <h3 className="tt-serif" style={{ marginTop: 0 }}>
            {t("receipt.askTitle")}
          </h3>
          <p className="tt-muted" style={{ fontSize: 14, marginTop: 0 }}>
            {t("receipt.askBodyPrint")}
          </p>
          <ReceiptPrint orderIds={orderIds} paymentId={paymentId} issued={issued} disabled={false} />
          <button
            type="button"
            className="tt-btn tt-btn-ghost"
            style={{ width: "100%", marginTop: 6 }}
            onClick={onClose}
          >
            {t("receipt.noThanks")}
          </button>
        </>
      ) : sent ? (
        <>
          <h3 className="tt-serif" style={{ marginTop: 0 }}>
            {t("receipt.sentTitle")}
          </h3>
          <p className="tt-muted" style={{ fontSize: 14 }}>
            {t("receipt.sentBody", { email })}
          </p>
          <ReceiptPrint orderIds={orderIds} paymentId={paymentId} issued={issued} disabled={false} />
          <button
            className="tt-btn tt-btn-primary"
            style={{ width: "100%", marginTop: 16 }}
            onClick={onClose}
          >
            {t("receipt.done")}
          </button>
        </>
      ) : (
        <form onSubmit={send}>
          <h3 className="tt-serif" style={{ marginTop: 0 }}>
            {t("receipt.askTitle")}
          </h3>
          <p className="tt-muted" style={{ fontSize: 14, marginTop: 0 }}>
            {t("receipt.askBody")}
          </p>

          <input
            className="tt-input"
            style={{ width: "100%", marginTop: 12 }}
            type="email"
            inputMode="email"
            autoComplete="email"
            placeholder={t("receipt.placeholder")}
            aria-label={t("receipt.placeholder")}
            maxLength={EMAIL_MAX}
            value={email}
            onChange={e => setEmail(e.target.value)}
            onBlur={() => setTouched(true)}
            aria-invalid={showInvalid}
          />
          <PrivacyHint field="email" />

          {showInvalid && (
            <p className="tt-receipt-error" role="alert">
              {t("receipt.badEmail")}
            </p>
          )}

          <p className="tt-receipt-promise">{t("receipt.promise")}</p>

          {confirming && (
            <p className="tt-muted" role="status" style={{ fontSize: 13 }}>
              {t("receipt.confirmingHint")}
            </p>
          )}
          {error && (
            <p className="tt-receipt-error" role="alert">
              {error}
            </p>
          )}

          <button
            className="tt-btn tt-btn-primary"
            style={{ width: "100%", marginTop: 14 }}
            type="submit"
            disabled={busy || !valid}
          >
            {confirming ? t("receipt.confirming") : busy ? t("receipt.sending") : t("receipt.send")}
          </button>
          <ReceiptPrint orderIds={orderIds} paymentId={paymentId} issued={issued} disabled={busy} />
          <button
            type="button"
            className="tt-btn tt-btn-ghost"
            style={{ width: "100%", marginTop: 6 }}
            onClick={onClose}
          >
            {t("receipt.noThanks")}
          </button>
        </form>
      )}
    </Modal>
  );
}
