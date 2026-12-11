"use client";

import { useState } from "react";
import { Modal } from "@/components/ui/Modal.react-component";
import { useToast } from "@/components/ui/Toast.react-component";
import { useT } from "@/lib/i18n/context";
import type { DeskPickup } from "@/lib/pickup-desk";

const REASON_MAX = 500;

interface PickupNoShowDialogProps {
  pickup: DeskPickup;
  onClose: () => void;
  onDecided: () => void;
}

/**
 * A manager's no-show decision: refund or not, and why. One request
 * reference per dialog, so a retry after a lost reply is the same decision
 * (resolve_pickup_no_show_v1), never a second refund.
 */
export default function PickupNoShowDialog({ pickup, onClose, onDecided }: PickupNoShowDialogProps) {
  const t = useT();
  const toast = useToast();
  const [decision, setDecision] = useState<"keep" | "refund">("keep");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ref] = useState(() => crypto.randomUUID());

  async function submit(): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/pickups/no-show", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orderId: pickup.orderId, decision, reason: reason.trim(), ref }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? t("done.networkError"));
        return;
      }
      const key = data.decision === "refund"
        ? (data.refundPending ? "pickupDesk.recordedRefundPending" : "pickupDesk.recordedRefund")
        : "pickupDesk.recordedKeep";
      toast(t(key, { ref: pickup.ref }));
      onDecided();
    } catch {
      setError(t("done.networkError"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open onClose={onClose} maxWidth={440} label={t("pickupDesk.noShowTitle", { ref: pickup.ref })}>
      <h3 className="tt-serif tt-mt-0 tt-mb-1">{t("pickupDesk.noShowTitle", { ref: pickup.ref })}</h3>
      <p className="tt-muted tt-subline tt-text-13 tt-mt-0">{t("pickupDesk.noShowBody")}</p>
      <div className="tt-writeoff-fields">
        <div className="tt-field" role="group" aria-labelledby="tt-noshow-decision">
          <div className="tt-mod-label" id="tt-noshow-decision">{t("pickupDesk.decision")}</div>
          <div className="tt-tip-row tt-flex-wrap">
            {(["keep", "refund"] as const).map(option => (
              <button key={option} type="button" aria-pressed={decision === option}
                className={`tt-tip-chip ${decision === option ? "tt-tip-chip-active" : ""}`}
                onClick={() => setDecision(option)}>
                {t(option === "keep" ? "pickupDesk.decisionKeep" : "pickupDesk.decisionRefund")}
              </button>
            ))}
          </div>
        </div>
        <div className="tt-field">
          <label className="tt-mod-label" htmlFor="tt-noshow-reason">{t("pickupDesk.reason")}</label>
          <textarea id="tt-noshow-reason" className="tt-input tt-w-full tt-write-off-note-height tt-resize-y"
            maxLength={REASON_MAX} placeholder={t("pickupDesk.reasonPlaceholder")} value={reason}
            onChange={e => setReason(e.target.value)} />
        </div>
      </div>
      {error && <p className="tt-field-error" role="alert">{error}</p>}
      <div className="tt-bill-actions tt-pickup-noshow-actions">
        <button type="button" className="tt-btn tt-btn-ghost" disabled={busy} onClick={onClose}>
          {t("common.cancel")}
        </button>
        <button type="button" className={`tt-btn ${decision === "refund" ? "tt-btn-danger" : "tt-btn-primary"}`}
          disabled={busy || reason.trim().length === 0} onClick={() => void submit()}>
          {t("pickupDesk.confirm")}
        </button>
      </div>
    </Modal>
  );
}
