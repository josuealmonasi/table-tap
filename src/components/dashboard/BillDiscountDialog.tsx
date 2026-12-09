"use client";

import { usePaymentCheck } from "@/hooks/usePaymentCheck";

import { useState } from "react";
import { Modal } from "@/components/ui/Modal";
import { badgesChanged } from "@/hooks/useBadges";
import WriteOffDialog from "./WriteOffDialog";
import type { WriteOffReason } from "@/lib/write-off";
import { useT } from "@/lib/i18n/context";
import { useToast } from "@/components/ui/Toast";
import { formatMoney } from "@/lib/format";
import { normalizeCoupon } from "@/lib/coupons";
import { useCouponOptions } from "@/hooks/useCouponOptions";
import CouponCodePicker from "./CouponCodePicker";
import OpenBillSummary from "./OpenBillSummary";
import { remainingBill, type OpenBill } from "@/lib/open-bills";

interface BillDiscountDialogProps {
  open: boolean;
  onClose: () => void;
  bill: OpenBill;
  currency: string;
  /** A waiter may ask for a discount; only a manager grants one. */
  canApprove: boolean;
  onApplied: () => void;
}

/**
 * Applying a promotion to a bill somebody is about to pay.
 *
 * The manager is standing at the table with the diner waiting, so the dialog
 * is the bill and one field. The code is the restaurant's own — the kind that
 * is never printed for customers, applied when someone shows a membership card
 * — and the amount is worked out on the server against the bill as it stands.
 */
export default function BillDiscountDialog({
  open,
  onClose,
  bill,
  currency: menuCurrency,
  canApprove,
  onApplied,
}: BillDiscountDialogProps) {
  const t = useT();
  const currency = bill.currency ?? menuCurrency;
  const toast = useToast();
  const [code, setCode] = useState("");
  const [closing, setClosing] = useState(false);
  const [busy, setBusy] = useState(false);

  /**
   * Closes the bill without collecting for it — a walkout, a courtesy, or an
   * order that should never have been rung up. A waiter's is a request; a
   * manager's is the decision.
   */
  async function writeOff(reason: WriteOffReason, note: string): Promise<void> {
    setError(null);
    setBusy(true);
    try {
      const res = await fetch("/api/bill/write-off", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // A counter bill has no table, so it names its orders instead.
        body: JSON.stringify({
          orderIds: bill.orderIds,
          reason,
          note,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        paymentCheck.capture(data, { kind: "orders", orderIds: bill.orderIds });
        setError(data.error ?? t("apiErr.generic"));
        return;
      }
      badgesChanged();
      toast(data.pending ? t("writeOff.sent") : t("writeOff.done"));
      setClosing(false);
      onApplied();
      onClose();
    } catch {
      setError(t("done.networkError"));
    } finally {
      setBusy(false);
    }
  }
  const [error, setError] = useState<string | null>(null);
  const paymentCheck = usePaymentCheck(() => { onApplied(); onClose(); }, `${open}:${bill.key}`);

  const discountBlocked = bill.split ? "dash.billSplitDiscount"
    : (bill.collected ?? 0) > 0 ? "dash.billCollectedDiscount"
    : bill.discounted ? "dash.billAlreadyDiscounted" : null;
  // The same bill the submit below names, so what is offered is what applies.
  const coupons = useCouponOptions(
    open && !discountBlocked,
    { tableId: bill.tableId, orderId: bill.tableId ? null : bill.orderIds[0], currency },
    bill.total,
  );

  function pick(next: string): void {
    setCode(next);
    setError(null);
  }

  async function submit(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    if (discountBlocked) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/bill/discount", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tableId: bill.tableId ?? undefined,
          currency,
          orderId: bill.tableId ? undefined : bill.orderIds[0],
          code: normalizeCoupon(code),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        paymentCheck.capture(data, bill.tableId ? { kind: "table", tableId: bill.tableId, currency }
          : { kind: "orders", orderIds: [bill.orderIds[0]] });
        setError(data.error ?? t("apiErr.generic"));
        return;
      }
      toast(
        data.pending
          ? t("dash.billRequested")
          : t("dash.billApplied", { amount: formatMoney(data.amount, currency) }),
      );
      setCode("");
      onApplied();
      onClose();
    } catch {
      setError(t("apiErr.generic"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {/* One dialog at a time. Asking why a bill is being cancelled replaces
          this one rather than stacking over it — two open dialogs trap focus
          against each other and take two Escapes to leave. */}
      <Modal
        open={open && !closing}
        onClose={onClose}
        maxWidth={460}
        label={t("dash.billApply")}
      >
        <OpenBillSummary bill={bill} currency={currency} />

        {discountBlocked ? (
          <p className="tt-muted" style={{ marginTop: "var(--tt-space-4)" }}>
            {t(discountBlocked)}
          </p>
        ) : (
          <form onSubmit={submit} style={{ marginTop: "var(--tt-space-4)" }}>
            <CouponCodePicker
              code={code}
              onCode={pick}
              options={coupons.options}
              loading={coupons.loading}
              failed={coupons.failed}
              currency={currency}
            />
            {paymentCheck.action}
            {error && (
              <p className="tt-field-error" style={{ margin: "var(--tt-space-2) 0 0" }}>
                {error}
              </p>
            )}
            {/* All three on one row: closing the bill on the left, what this
                form does on the right. It used to hang on its own line against
                the opposite edge from the other two. They sit as far apart as
                the row allows, which is what keeps a thumb off the wrong one. */}
            <div className="tt-prodform-actions" style={{ marginTop: "var(--tt-space-4)" }}>
              <button
                type="button"
                className="tt-btn tt-btn-ghost tt-btn-sm tt-bill-close"
                onClick={() => { setError(null); setClosing(true); }}
              >
                {canApprove ? t("writeOff.title") : t("writeOff.request")}
              </button>
              <button
                type="submit"
                className="tt-btn tt-btn-primary tt-btn-sm"
                disabled={busy || !code.trim()}
              >
                {canApprove ? t("dash.billApplyCta") : t("dash.billRequestCta")}
              </button>
              <button
                type="button"
                className="tt-btn tt-btn-ghost tt-btn-sm"
                onClick={onClose}
              >
                {t("menu.cancel")}
              </button>
            </div>
          </form>
        )}
        {discountBlocked && <button type="button" className="tt-btn tt-btn-ghost tt-btn-sm tt-bill-close"
          onClick={() => { setError(null); setClosing(true); }}>
          {canApprove ? t("writeOff.title") : t("writeOff.request")}
        </button>}
      </Modal>
      <WriteOffDialog
        open={closing}
        onClose={() => setClosing(false)}
        amount={remainingBill(bill)}
        collected={bill.collected}
        currency={currency}
        canApprove={canApprove}
        busy={busy}
        error={error}
        paymentCheck={paymentCheck.action}
        onSubmit={writeOff}
      />
    </>
  );
}
