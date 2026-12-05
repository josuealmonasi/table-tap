"use client";

import { useState, type FormEvent } from "react";
import { Modal } from "@/components/ui/Modal";
import { useT } from "@/lib/i18n/context";
import { planLabel } from "@/lib/plan";
import { planExtensionBounds } from "@/lib/admin-plan-date";
import type { TierBilling } from "@/lib/admin-tier";

type BillingChoice = TierBilling | "unchanged";

export interface TierAssignment {
  plan: string;
  billing?: TierBilling;
  payBy?: string;
  extendUntil?: string;
}

interface AdminTierDialogProps {
  name: string;
  plan: string;
  plans: string[];
  billedByStripe: boolean;
  busy: boolean;
  onClose: () => void;
  onAssign: (choice: TierAssignment) => void;
}

function dayFromNow(days: number): string {
  return new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
}

export default function AdminTierDialog({ name, plan: currentPlan, plans, billedByStripe, busy, onClose, onAssign }: AdminTierDialogProps) {
  const t = useT();
  const [plan, setPlan] = useState(currentPlan);
  // Carta is free and never ends: there is no billing to keep or date to extend.
  const [billing, setBilling] = useState<BillingChoice>(currentPlan === "carta" ? "free" : "unchanged");
  const [payBy, setPayBy] = useState(dayFromNow(7));
  const [extendUntil, setExtendUntil] = useState("");
  const label = planLabel(plan);
  const complimentary = billing === "free" || billing === "test";
  const bounds = planExtensionBounds();

  function pickPlan(plan: string): void {
    setPlan(plan);
    setBilling(current => {
      if (plan === "carta" && (current === "payment_link" || current === "next_bill")) return "free";
      if (plan !== currentPlan && current === "unchanged") {
        return plan === "carta" ? "free" : billedByStripe ? "next_bill" : "payment_link";
      }
      return current;
    });
  }

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (busy) return;
    onAssign({
      plan,
      billing: billing === "unchanged" ? undefined : billing,
      extendUntil: plan !== "carta" && extendUntil ? extendUntil : undefined,
      // End of the pay-by day in Mexico City.
      payBy: billing === "payment_link" && !extendUntil ? `${payBy}T23:59:00-06:00` : undefined,
    });
  }

  return (
    <Modal open onClose={() => { if (!busy) onClose(); }} maxWidth={460} title={t("admin.managePlanTitle", { name })}>
      <form className="tt-prodform" onSubmit={submit}>
        <label className="tt-field">
          <span className="tt-mod-label">{t("admin.plan")}</span>
          <select className="tt-input" value={plan} onChange={event => pickPlan(event.target.value)}>
            {plans.map(option => <option key={option} value={option}>{planLabel(option)}</option>)}
          </select>
        </label>
        <label className="tt-field">
          <span className="tt-mod-label">{t("admin.tierBilling")}</span>
          <select className="tt-input" value={billing} onChange={event => setBilling(event.target.value as BillingChoice)}>
            {plan === currentPlan && plan !== "carta" && <option value="unchanged">{t("admin.tierKeepBilling")}</option>}
            {plan !== "carta" && <option value="next_bill">{t("admin.tierNextBill")}</option>}
            {plan !== "carta" && <option value="payment_link">{t("admin.tierPaymentLink")}</option>}
            <option value="free">{t("admin.tierFree")}</option>
            <option value="test">{t("admin.tierTest")}</option>
          </select>
        </label>
        {plan !== "carta" && (
          <label className="tt-field">
            <span className="tt-mod-label">{t("admin.tierExtendUntil")}</span>
            <input className="tt-input" type="date" value={extendUntil} {...bounds} required={billing === "unchanged"}
              onChange={event => setExtendUntil(event.target.value)} />
          </label>
        )}
        {billing === "payment_link" && !extendUntil && (
          <label className="tt-field">
            <span className="tt-mod-label">{t("admin.tierPayBy")}</span>
            <input className="tt-input" type="date" required value={payBy}
              min={dayFromNow(1)} max={dayFromNow(59)} onChange={event => setPayBy(event.target.value)} />
          </label>
        )}
        {billing !== "unchanged" && (
          <p className="tt-muted" style={{ margin: 0, fontSize: 13 }}>
            {t(billing === "next_bill" ? "admin.tierNextBillMsg"
              : billing === "payment_link" ? "admin.tierPaymentLinkMsg"
                : billing === "test" ? "admin.tierTestMsg" : "admin.planConfirmMsg", { plan: label })}
          </p>
        )}
        {complimentary && billedByStripe && (
          <p className="tt-muted" style={{ margin: 0, fontSize: 13 }}>{t("admin.tierCancelStripe")}</p>
        )}
        <div className="tt-prodform-actions">
          {busy ? <span role="status">{t("common.saving")}</span> : (
            <>
              <button type="button" className="tt-btn tt-btn-ghost tt-btn-sm" onClick={onClose}>{t("common.cancel")}</button>
              <button type="submit" className="tt-btn tt-btn-primary tt-btn-sm">{t("common.save")}</button>
            </>
          )}
        </div>
      </form>
    </Modal>
  );
}
