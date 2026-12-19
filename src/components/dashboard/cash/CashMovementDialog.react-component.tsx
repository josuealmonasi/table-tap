"use client";

import { useRef, useState } from "react";
import { useRetryIntent } from "@/hooks/useRetryIntent";
import PendingAttempt from "@/components/ui/PendingAttempt.react-component";
import { Modal } from "@/components/ui/Modal.react-component";
import { useT } from "@/lib/i18n/context";
import { useToast } from "@/components/ui/Toast.react-component";
import { formatMoney } from "@/lib/format";
import { typedDecimal } from "@/lib/typed-decimal";

interface CashMovementDialogProps {
  /** A shift opened with its cash, or cash taken out; null when shut. */
  kind: "opening" | "withdrawal" | null;
  currency: string;
  shiftCurrency?: string;
  shiftId?: string;
  onClose: () => void;
  onSaved: () => void;
}

/**
 * Opening a shift with the cash the drawer starts with, or writing down cash
 * taken out of it. One form for both: an amount, and for a withdrawal what it
 * was for.
 */
/** A typed amount as money ("50" → MX$50.00); left as typed if it is not one. */
function shownMoney(typed: string | undefined, currency: string): string {
  const value = typedDecimal(typed, 2);
  return value === null ? `${typed ?? ""} ${currency}` : formatMoney(value, currency);
}

/**
 * What became of a withdrawal: a cashier's waits for a manager, and a late
 * retry may find it was removed or rejected meanwhile. Never "recorded" then.
 */
function withdrawalOutcome(data: { pending?: boolean; removed?: boolean; rejected?: boolean }): string {
  if (data.removed) return "corte.withdrawalWasRemoved";
  if (data.rejected) return "corte.withdrawalWasRejected";
  return data.pending ? "corte.withdrawalPendingSaved" : "corte.withdrawalSaved";
}

export default function CashMovementDialog({ kind, currency, shiftCurrency = currency, shiftId, onClose, onSaved }: CashMovementDialogProps) {
  const t = useT();
  const attempt = useRetryIntent();
  const inFlight = useRef(false);
  const reviewedCurrency = useRef(shiftCurrency);
  // One opening, one reference: a send whose reply was lost is sent again with
  // it, even after the dialog was closed and opened again, and the server
  // answers with the shift it already opened (bl39 finding 5).
  const openRef = useRef<string | null>(null);
  // The currency that reference's count was typed in: a retry resends it, and
  // a switch since then asks for a new count (reviewbills 4).
  // The count and currency that reference carries, frozen together until the
  // server answers: a reopened dialog resends exactly them, never a new count
  // in another currency under the old reference (reviewbills2).
  const openDraft = useRef<{ amount: string; currency: string } | null>(null);
  // The currency the server said the menu now uses, kept until the page's own
  // refresh agrees, so a stale page does not flip the count back (reviewbills2).
  const [confirmedCurrency, setConfirmedCurrency] = useState<string | null>(null);
  const toast = useToast();
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const [purpose, setPurpose] = useState<"tips" | "other">("other");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [shownFor, setShownFor] = useState<typeof kind>(null);
  // The shift the cashier was looking at when the form opened. A live refresh
  // can swap the props for a newer shift while the amount is being typed; the
  // withdrawal must not quietly go to that one (sweep-live finding 2).
  const [reviewedShift, setReviewedShift] = useState<{ shiftId?: string; currency: string }>({ shiftId, currency: shiftCurrency });

  const frozen = attempt.frozen<{ amount: string; note: string; purpose: "tips" | "other" }>();
  const pending = attempt.pending();
  const menuCurrency = confirmedCurrency ?? currency;
  if (confirmedCurrency === currency) setConfirmedCurrency(null);
  const shownCurrency = pending ? reviewedCurrency.current
    : kind === "opening" ? openDraft.current?.currency ?? reviewedShift.currency : shiftCurrency;
  // Each time it opens it starts afresh, unless the withdrawal still needs an answer.
  if (kind !== shownFor) {
    setShownFor(kind);
    setAmount(frozen?.amount ?? "");
    setNote(frozen?.note ?? "");
    setPurpose(frozen?.purpose ?? "other");
    setError(null);
    setReviewedShift({ shiftId, currency: kind === "opening" ? menuCurrency : shiftCurrency });
    if (kind === "opening" && openDraft.current) setAmount(openDraft.current.amount);
  }
  const shiftChanged = kind === "withdrawal" && !pending
    && (reviewedShift.shiftId !== shiftId || reviewedShift.currency !== shiftCurrency);

  // An opening counted in one currency is never sent as another: a switch
  // while it was typed clears the count, unless a send is still unanswered.
  const openingCurrencyChanged = kind === "opening" && !openDraft.current && reviewedShift.currency !== menuCurrency;

  async function submit(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    if (!kind || inFlight.current) return;
    if (openingCurrencyChanged) {
      setReviewedShift({ shiftId, currency: menuCurrency });
      setAmount("");
      setError(t("apiErr.shiftCurrencyChanged", { currency: menuCurrency }));
      return;
    }
    if (shiftChanged) {
      // Kept as typed; sent only once the cashier has seen the shift it goes to.
      setReviewedShift({ shiftId, currency: shiftCurrency });
      setError(t("corte.shiftChangedReview", { currency: shiftCurrency }));
      return;
    }
    if (!attempt.pending()) reviewedCurrency.current = shiftCurrency;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    if (shownKind === "opening" && !openRef.current) {
      openRef.current = crypto.randomUUID();
      openDraft.current = { amount, currency: reviewedShift.currency };
    }
    try {
      const res = await fetch(shownKind === "opening" ? "/api/cash-shift" : "/api/cash-drawer", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: shownKind === "opening" ? JSON.stringify({ action: "open", amount: openDraft.current?.amount, currency: openDraft.current?.currency, ref: openRef.current })
          : attempt.body({ kind: "withdrawal", shiftId, amount, note, purpose }),
      });
      const data = await res.json();
      if (shownKind === "withdrawal" && ((res.ok && data.id) || (!res.ok && attempt.settles(res.status)))) attempt.clear();
      // Kept through a lost reply or a busy server, so the next send can find
      // the shift; a definite answer (opened, refused) lets the next one be new.
      if (shownKind === "opening" && (res.ok || [400, 403, 409].includes(res.status))) { openRef.current = null; openDraft.current = null; }
      if (!res.ok) {
        // The menu's currency changed: the count was in the old one.
        if (shownKind === "opening" && typeof data.currency === "string") {
          setReviewedShift({ shiftId, currency: data.currency });
          setConfirmedCurrency(data.currency);
          setAmount("");
        }
        setError(data.error ?? t("apiErr.generic"));
        return;
      }
      if (!data.id) throw new Error("Missing movement result");
      toast(shownKind === "opening" ? t(data.closed ? "shift.openedAlreadyClosed" : "shift.opened") : t(withdrawalOutcome(data)));
      onSaved();
      onClose();
    } catch {
      setError(t("done.networkError"));
    } finally {
      inFlight.current = false;
      attempt.ended();
      setBusy(false);
    }
  }

  // An older withdrawal must never be presented as a new drawer opening.
  const shownKind = pending && kind !== null ? "withdrawal" : kind;
  const title = shownKind === "opening" ? t("shift.openTitle") : t("corte.withdrawalTitle");
  return (
    <Modal open={kind !== null} onClose={onClose} maxWidth={420} title={title}>
      <form className="tt-prodform" onSubmit={e => void submit(e)}>
        <p className="tt-muted tt-mt-0 tt-text-13">
          {shownKind === "opening" ? t("shift.openHint") : t("corte.withdrawalHint")}
        </p>
        {attempt.unconfirmed() && <PendingAttempt message={t("pending.withdrawal", { amount: shownMoney(frozen?.amount, shownCurrency) })} busy={busy} onDiscard={() => { if (!inFlight.current) attempt.clear(); }} />}
        <label className="tt-field">
          <span className="tt-mod-label">{shownKind === "opening" ? t("corte.opening") : t("corte.amount")} · {shownCurrency}</span>
          <input
            className="tt-input"
            inputMode="decimal"
            disabled={busy || pending || (kind === "opening" && openDraft.current !== null)}
            value={frozen?.amount ?? amount}
            onChange={e => setAmount(e.target.value)}
            placeholder="0.00"
            autoFocus
            required
          />
        </label>
        {shownKind === "withdrawal" && (
          <label className="tt-field">
            <span className="tt-mod-label">{t("corte.withdrawalPurpose")}</span>
            <select className="tt-input" disabled={busy || pending} value={frozen?.purpose ?? purpose}
              onChange={e => setPurpose(e.target.value === "tips" ? "tips" : "other")}>
              <option value="other">{t("corte.otherWithdrawal")}</option>
              <option value="tips">{t("corte.tipsOut")}</option>
            </select>
          </label>
        )}
        {shownKind === "withdrawal" && (
          <label className="tt-field">
            <span className="tt-mod-label">{t("corte.withdrawalNote")}</span>
            <input
              className="tt-input"
              disabled={busy || pending}
              value={frozen?.note ?? note}
              onChange={e => setNote(e.target.value)}
              maxLength={140}
              placeholder={t("corte.withdrawalNotePlaceholder")}
            />
          </label>
        )}
        {error && <p className="tt-field-error" role="alert">{error}</p>}
        <div className="tt-prodform-actions">
          <button type="submit" className="tt-btn tt-btn-primary" disabled={busy || !(frozen?.amount ?? amount).trim()}>
            {busy ? t("common.saving") : pending ? t("pending.sendAgain") : shownKind === "opening" ? t("shift.open") : t("corte.save")}
          </button>
          <button type="button" className="tt-btn tt-btn-ghost" onClick={onClose}>{t("menu.cancel")}</button>
        </div>
      </form>
    </Modal>
  );
}
