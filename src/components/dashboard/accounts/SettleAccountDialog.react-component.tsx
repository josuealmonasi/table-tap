"use client";

import { usePaymentCheck } from "@/hooks/usePaymentCheck";

import { useMemo, useState } from "react";
import CashChange from "@/components/dashboard/CashChange.react-component";
import { Modal } from "@/components/ui/Modal.react-component";
import { useT } from "@/lib/i18n/context";
import { useToast } from "@/components/ui/Toast.react-component";
import { formatMoney } from "@/lib/format";
import TipPicker from "@/components/customer/TipPicker.react-component";
import { applyPayment } from "@/lib/table-balance";

interface SettleAccountDialogProps {
  open: boolean;
  onClose: () => void;
  accountId: string;
  name: string;
  /** The balance on screen: what the customer is paying. */
  owed: number;
  currency: string;
  /** The unpaid orders behind `owed`: the collection is refused if they changed. */
  orderIds: string[];
  onSettled: () => void;
  onRefresh?: () => void | Promise<void>;
}

/**
 * The customer pays their account at the till, all of it. The tip chips are
 * the ones the diner's own cart shows, so the customer decides the same way
 * whether they pay here or on their phone; then cash or the terminal.
 */
export default function SettleAccountDialog({
  open, onClose, accountId, name, owed, currency, orderIds, onSettled, onRefresh = onSettled,
}: SettleAccountDialogProps) {
  const t = useT();
  const toast = useToast();
  const [tipPct, setTipPct] = useState(0);
  const [tipCustom, setTipCustom] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // One reference per review: a second tap, or a retry after a lost answer, is
  // the same payment, not another. A refreshed balance is a new review.
  const reviewed = orderIds.length > 0 ? `${owed}:${orderIds.join(",")}` : "";
  const ref = useMemo(() => (open && reviewed ? crypto.randomUUID() : ""), [open, reviewed]);
  const paymentCheck = usePaymentCheck(onRefresh, `${open}:${accountId}`);

  const tip = tipCustom ?? Math.round(owed * tipPct) / 100;
  const taken = applyPayment(owed, owed, tip);
  const safeTip = taken.tip;
  const money = (n: number) => formatMoney(n, currency);

  async function collect(method: "cash" | "card"): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/accounts/settle", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accountId, expected: owed, currency, tip: safeTip, method, ref, orderIds }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        paymentCheck.capture(data, { kind: "account", accountId });
        setError(data.error ?? t("apiErr.generic"));
        return;
      }
      toast(t("settle.recorded", { amount: formatMoney(data.amount, data.currency ?? currency), tip: formatMoney(data.tip, data.currency ?? currency) }));
      onSettled();
      onClose();
    } catch {
      setError(t("done.networkError"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open={open} onClose={onClose} maxWidth={460} title={t("accounts.settleTitle", { name })}>
      <p className="tt-account-settle-owed">{t("accounts.settleOwed", { amount: money(owed) })}</p>
      <div className="tt-pos-tip">
        <TipPicker
          currency={currency}
          tipPct={tipCustom !== null ? 0 : tipPct}
          tipCustom={tipCustom}
          maxTip={owed}
          onPresetTip={pct => {
            setTipCustom(null);
            setTipPct(pct);
          }}
          onCustomTip={amount => {
            setTipCustom(amount);
            if (amount !== null) setTipPct(0);
          }}
        />
      </div>
      <p className="tt-account-settle-total">{t("accounts.settleTotal", { amount: money(owed + safeTip) })}</p>
      {tip > owed && <p className="tt-field-error" role="alert">{t("tip.tooLarge", { max: money(owed) })}</p>}
      <CashChange amount={owed + safeTip} currency={currency} />
      {paymentCheck.action}
      {error && <p className="tt-field-error" role="alert">{error}</p>}
      <div className="tt-bill-actions">
        <button type="button" className="tt-btn tt-btn-primary tt-btn-lg tt-w-full" disabled={busy || tip > owed || !ref} onClick={() => void collect("cash")}>
          {t("settle.cash")}
        </button>
        <button type="button" className="tt-btn tt-btn-outline tt-btn-lg tt-w-full tt-mt-2" disabled={busy || tip > owed || !ref} onClick={() => void collect("card")}>
          {t("settle.card")}
        </button>
      </div>
    </Modal>
  );
}
