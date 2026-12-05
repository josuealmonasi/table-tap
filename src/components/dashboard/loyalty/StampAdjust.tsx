"use client";

import { useState } from "react";
import { useT } from "@/lib/i18n/context";
import { useToast } from "@/components/ui/Toast";
import { MAX_ADJUST, REASON_MAX, REASON_MIN } from "@/lib/loyalty/adjust-limits";

interface StampAdjustProps {
  code: string;
  /** Stamps the card holds now, and the most it can hold: the bounds the database checks too. */
  visits: number;
  goal: number;
  onChanged: (code: string) => Promise<void>;
}

const STEPS = [-3, -2, -1, 1, 2, 3].filter(n => Math.abs(n) <= MAX_ADJUST);

/**
 * Add or take back one to three stamps, with a reason (backlog 115). A step
 * the card cannot take — below zero, past its goal — is not offered, so the
 * screen never promises what the database refuses.
 */
export default function StampAdjust({ code, visits, goal, onChanged }: StampAdjustProps) {
  const t = useT();
  const toast = useToast();
  const [delta, setDelta] = useState<number | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const fits = (n: number): boolean => visits + n >= 0 && visits + n <= goal;
  const ready = delta !== null && fits(delta) && reason.trim().length >= REASON_MIN;

  async function submit(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    if (!ready) return;
    setBusy(true);
    try {
      const res = await fetch("/api/loyalty/adjust", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code, delta, reason: reason.trim() }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { toast(data.error ?? t("done.networkError"), "error"); return; }
      toast(t(delta > 0 ? "stampAdjust.added" : "stampAdjust.removed", { n: Math.abs(delta) }));
      setDelta(null);
      setReason("");
      await onChanged(code);
    } catch {
      toast(t("done.networkError"), "error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="tt-prodform" onSubmit={submit} data-stamp-adjust>
      <h3 className="tt-loyalty-subhead">{t("stampAdjust.title")}</h3>
      <div className="tt-stamp-steps" role="group" aria-label={t("stampAdjust.title")}>
        {STEPS.map(n => (
          <button key={n} type="button" aria-pressed={delta === n} disabled={busy || !fits(n)}
            className={`tt-btn tt-btn-sm ${delta === n ? "tt-btn-primary" : "tt-btn-outline"}`}
            onClick={() => setDelta(n)}>
            {n > 0 ? `+${n}` : `−${-n}`}
          </button>
        ))}
      </div>
      <label className="tt-field">
        <span className="tt-mod-label">{t("stampAdjust.reason")}</span>
        <input className="tt-input" value={reason} maxLength={REASON_MAX} placeholder={t("stampAdjust.reasonHint")}
          onChange={e => setReason(e.target.value)} />
      </label>
      <div className="tt-prodform-actions">
        <button type="submit" className="tt-btn tt-btn-primary tt-btn-sm" disabled={busy || !ready}>
          {delta === null ? t("stampAdjust.pick") : t(delta > 0 ? "stampAdjust.add" : "stampAdjust.remove", { n: Math.abs(delta) })}
        </button>
      </div>
    </form>
  );
}
