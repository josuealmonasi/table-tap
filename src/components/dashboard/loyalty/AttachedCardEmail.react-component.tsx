"use client";

import { useState } from "react";
import { useT } from "@/lib/i18n/context";
import { codeFromScan, normalizeCode } from "@/lib/loyalty/code";
import CardEmail from "@/components/loyalty/CardEmail.react-component";
import QrScanner from "../QrScanner.react-component";

interface AttachedCardEmailProps {
  suffix: string;
  target?: { restaurantId?: string; orderId?: string; sessionId?: string; tableId?: string };
  code?: string | null;
  email?: string | null;
  disabled: boolean;
  onCode?: (code: string) => void;
}

/** A bill gives only the suffix. Scan the card again to edit without publishing its bearer code. */
export default function AttachedCardEmail({ suffix, target, code, email, disabled, onCode }: AttachedCardEmailProps) {
  const t = useT();
  const [scanning, setScanning] = useState(false);
  const [typed, setTyped] = useState("");
  const [found, setFound] = useState<string | null>(null);
  const [error, setError] = useState(false);
  const known = code || found;
  const [checking, setChecking] = useState(false);
  async function selectCode(value: string): Promise<void> {
    if (disabled || checking) return;
    const normal = normalizeCode(value);
    if (!normal || !target) { setError(true); return; }
    setChecking(true);
    setError(false);
    try {
      const res = await fetch("/api/loyalty/attach", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...target, code: normal, verify: true }),
      });
      const answer = await res.json();
      if (!res.ok || answer.matches !== true) { setError(true); return; }
      setFound(normal);
      onCode?.(normal);
    } catch { setError(true); }
    finally { setChecking(false); }
  }
  if (known) return <CardEmail key={known} code={known} disabled={disabled} />;
  return <div>
    <p className="tt-card-email-address">{email === undefined ? t("cardEmail.scanToRead") : email || t("cardEmail.none")}</p>
    <button type="button" className="tt-btn tt-btn-ghost tt-btn-sm" disabled={disabled} onClick={() => setScanning(s => !s)}>{t("cardEmail.edit")}</button>
    {scanning && <>
      <label className="tt-field"><span>{t("rewards.codeLabel")}</span><input className="tt-input" value={typed} onChange={e => setTyped(e.target.value)} autoComplete="off" /></label>
      <button type="button" className="tt-btn tt-btn-ghost tt-btn-sm" disabled={disabled || checking || !normalizeCode(typed)} onClick={() => void selectCode(typed)}>{t("rewards.check")}</button>
      <QrScanner label={t("loyaltyAdmin.scan")} title={t("cardEmail.title")} hint={t("loyaltyAdmin.scanning")}
        noCamera={t("loyalty.noCamera")} onRead={raw => {
          if (disabled || checking) return "keep-looking";
          const normal = codeFromScan(raw);
          if (!normal) return "keep-looking";
          void selectCode(normal); return "taken";
        }} />
    </>}
    {error && <p role="alert" className="tt-field-error">{t("cardEmail.differentCard", { suffix })}</p>}
  </div>;
}
