"use client";

import { useRef, useState } from "react";
import { useConfirm } from "@/components/ui/ConfirmDialog.react-component";
import { useToast } from "@/components/ui/Toast.react-component";
import { useT } from "@/lib/i18n/context";
import { SALDO_CAP_BOUNDS, SALDO_CAP_KEYS } from "@/lib/saldo/caps";
import type { SaldoCaps, SaldoSettings } from "@/lib/saldo/types";
import SettingsToggle from "./SettingsToggle.react-component";

interface SaldoCardProps {
  settings: SaldoSettings;
  /** In the pilot, on a plan and currency that allow it. Switching off never needs this. */
  canEnable: boolean;
}

/** Caps are kept in centavos and typed in pesos; the count is itself. */
const unit = (key: keyof SaldoCaps): number => (key === "cashier_max_loads_24h_count" ? 1 : 100);
const typed = (caps: SaldoCaps): Record<string, string> =>
  Object.fromEntries(SALDO_CAP_KEYS.map(key => [key, String(caps[key] / unit(key))]));

/** The owner's Saldo switch and limits. */
export default function SaldoCard({ settings, canEnable }: SaldoCardProps) {
  const t = useT();
  const confirm = useConfirm();
  const toast = useToast();
  const [enabled, setEnabled] = useState(settings.enabled);
  const [values, setValues] = useState(() => typed(settings));
  const [busy, setBusy] = useState(false);
  // A request whose answer was lost keeps its key, so repeating it is the same one.
  const unanswered = useRef<{ request: string; key: string } | null>(null);

  async function save(change: { enabled: boolean; caps?: SaldoCaps }): Promise<void> {
    const request = JSON.stringify(change);
    const key = unanswered.current?.request === request ? unanswered.current.key : crypto.randomUUID();
    unanswered.current = { request, key };
    setBusy(true);
    try {
      const res = await fetch("/api/saldo/settings", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...change, key }) });
      const answer = await res.json() as { settings?: SaldoSettings; error?: string };
      if (res.status < 500) unanswered.current = null;
      if (!res.ok || !answer.settings) { toast(answer.error ?? t("apiErr.saldoSettingsFailed"), "error"); return; }
      setEnabled(answer.settings.enabled);
      if (change.caps) setValues(typed(answer.settings));
      toast(t("saldoSettings.saved"));
    } catch {
      toast(t("saldoSettings.noAnswer"), "error");
    } finally {
      setBusy(false);
    }
  }

  async function toggle(next: boolean): Promise<void> {
    if (next && !await confirm({ title: t("saldoSettings.confirmTitle"), message: t("saldoSettings.confirmMessage"),
      confirmLabel: t("saldoSettings.confirmLabel") })) return;
    await save({ enabled: next });
  }

  function saveCaps(e: React.FormEvent): void {
    e.preventDefault();
    const caps = Object.fromEntries(SALDO_CAP_KEYS.map(key => [key, Math.round(Number(values[key]) * unit(key))]));
    void save({ enabled, caps: caps as unknown as SaldoCaps });
  }

  return (
    <div className="tt-section" data-settings-card="saldo">
      <div className="tt-section-head">
        <h3 className="tt-serif tt-m-0">{t("saldoSettings.title")}</h3>
      </div>
      <SettingsToggle title={t("saldoSettings.enabled")} hint={t("saldoSettings.hint")}
        stateLabel={t(enabled ? "saldoSettings.on" : "saldoSettings.off")}
        checked={enabled} disabled={busy || (!canEnable && !enabled)} onChange={next => void toggle(next)} />
      <form className="tt-prodform tt-mt-3" onSubmit={saveCaps}>
        {SALDO_CAP_KEYS.map(key => (
          <label className="tt-field" key={key}>
            <span className="tt-mod-label">{t(`saldoSettings.${key}`)}</span>
            <input className="tt-input" type="number" inputMode="numeric" step="1" required disabled={busy}
              min={SALDO_CAP_BOUNDS[key][0] / unit(key)} max={SALDO_CAP_BOUNDS[key][1] / unit(key)}
              value={values[key]} onChange={e => setValues(v => ({ ...v, [key]: e.target.value }))} />
          </label>
        ))}
        <div className="tt-prodform-actions">
          <button type="submit" className="tt-btn tt-btn-primary tt-btn-sm" disabled={busy}>
            {busy ? t("common.saving") : t("saldoSettings.saveCaps")}
          </button>
        </div>
      </form>
    </div>
  );
}
