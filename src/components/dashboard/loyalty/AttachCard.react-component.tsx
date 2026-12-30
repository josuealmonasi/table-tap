"use client";

import AttachedCardEmail from "./AttachedCardEmail.react-component";
import { useState } from "react";
import { useLoyaltyAttachment, type LoyaltyAttachmentReader } from "@/hooks/useLoyaltyAttachment";
import { useT } from "@/lib/i18n/context";
import QrScanner from "@/components/dashboard/QrScanner.react-component";
import { codeFromScan, normalizeCode } from "@/lib/loyalty/code";
import type { AttachedCard } from "@/lib/loyalty/attachment";

export interface SelectedCard extends AttachedCard { code: string; attachment?: string }
interface AttachCardProps {
  active: boolean;
  target: { restaurantId?: string; orderId?: string; sessionId?: string; tableId?: string; preview?: boolean };
  disabled?: boolean;
  deviceCode?: string;
  useDeviceCard?: boolean;
  selection?: SelectedCard | null;
  onSelection?: (card: SelectedCard | null) => void;
  onBusy?: (busy: boolean) => void;
  onCardCode?: (code: string | null) => void;
  attachment?: LoyaltyAttachmentReader;
}

/** One selector for the till, the floor and the diner's saved bearer card. */
export default function AttachCard({ active, target, disabled = false, deviceCode, useDeviceCard = false, selection, onSelection, onBusy, onCardCode, attachment }: AttachCardProps) {
  const t = useT();
  const [attachedCode, setAttachedCode] = useState<{ code: string; label: string } | null>(null);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const localAttachment = useLoyaltyAttachment(active && !attachment ? target : null);
  const { data, error: readError, publish } = attachment ?? localAttachment;
  const card = target.preview ? selection : data?.card;

  async function attach(code: string | null, remove = false): Promise<void> {
    if (busy || disabled) return;
    if (remove && target.preview) { onSelection?.(null); return; }
    setBusy(true); onBusy?.(true); setError(null);
    try {
      const res = await fetch("/api/loyalty/attach", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...target, code, remove, ...(useDeviceCard ? { device: true } : {}) }),
      });
      const result = await res.json();
      if (!res.ok) { setError(result.error ?? t("apiErr.generic")); return; }
      if (target.preview) onSelection?.(result.card ? { ...result.card, code: code! } : null);
      else await publish({ enabled: true, card: result.card }, true);
      setAttachedCode(!remove && code && result.card ? { code, label: result.card.suffix } : null);
      if (!deviceCode && !useDeviceCard) onCardCode?.(remove ? null : code);
      setTyped("");
    } catch { setError(t("done.networkError")); }
    finally { setBusy(false); onBusy?.(false); }
  }

  if (active && readError) return <p role="alert" className="tt-field-error">{t("done.networkError")}</p>;
  if (!active || !data?.enabled) return null;
  const code = normalizeCode(typed);
  const emailCode = target.preview ? selection?.code : card && ("code" in card ? card.code : null)
    || (attachedCode?.label === card?.suffix ? attachedCode?.code : null);
  return <fieldset disabled={busy || disabled} style={{ border: 0, padding: 0, margin: "var(--tt-space-3) 0", minWidth: 0 }}>
    <legend className="tt-mod-label tt-attach-legend">{t("loyaltyAttach.title")}</legend>
    {card && <p role="status">{t("loyaltyAttach.attached", { code: card.suffix, progress: card.progress, goal: card.goal })}</p>}
    {deviceCode || useDeviceCard ? <button type="button" className="tt-btn tt-btn-outline" onClick={() => void attach(deviceCode ?? null)}>{t("loyaltyAttach.use")}</button>
      : card ? <button type="button" className="tt-btn tt-btn-ghost tt-btn-sm" onClick={() => void attach(null, true)}>{t("loyaltyAttach.remove")}</button>
      : <div className="tt-attach-code">
        <div className="tt-stamp-type-row">
          <input className="tt-input tt-rewards-code" value={typed} onChange={e => setTyped(e.target.value)}
            aria-label={t("rewards.codeLabel")} autoComplete="off" spellCheck={false} />
          <button type="button" className="tt-btn tt-btn-primary tt-btn-sm" disabled={!code} onClick={() => void attach(code)}>{t("loyaltyAttach.attach")}</button>
        </div>
        <QrScanner label={t("loyaltyAdmin.scan")} title={t("loyaltyAttach.title")} hint={t("loyaltyAdmin.scanning")}
          noCamera={t("loyalty.noCamera")} onRead={raw => {
            const found = codeFromScan(raw);
            if (!found) return "keep-looking";
            void attach(found); return "taken";
          }} />
      </div>}
    {!deviceCode && !useDeviceCard && card && <AttachedCardEmail key={card.suffix} suffix={card.suffix} target={target} code={emailCode}
      email={"email" in card ? card.email : undefined} disabled={busy || disabled} onCode={onCardCode} />}
    <p className="tt-muted">{t("loyaltyAttach.hint")}</p>
    {error && <p className="tt-field-error" role="alert">{error}</p>}
  </fieldset>;
}
