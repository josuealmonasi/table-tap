"use client";

import { useState } from "react";
import type { SettingsInput } from "@/hooks/useSettings";
import { useT } from "@/lib/i18n/context";
import { formatMoney } from "@/lib/format";

interface SupportLimitCardProps {
  limit: number;
  currency: string;
  saving: boolean;
  save: (input: Partial<SettingsInput>) => Promise<boolean>;
}

/** Default when the column has not been read yet: the owner's 2026-12-04 figure. */
const DEFAULT_SUPPORT_LIMIT = 1000;

/**
 * The most Support may decide on one request (backlog 116). Owner only:
 * a manager is who decides above it, so a manager setting it would be setting
 * their own workload.
 */
export default function SupportLimitCard({ limit, currency, saving, save }: SupportLimitCardProps) {
  const t = useT();
  const [value, setValue] = useState(String(limit));

  async function submit(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    // An empty box keeps the saved limit: saving it as 0 would stop Support.
    if (!value.trim() || !Number.isFinite(Number(value))) { setValue(String(limit)); return; }
    await save({ support_limit: Math.min(1_000_000, Math.max(0, Number(value))) });
  }

  return (
    <div className="tt-section" data-settings-card="support-limit">
      <div className="tt-section-head">
        <h3 className="tt-serif" style={{ margin: 0 }}>{t("dash.supportLimitTitle")}</h3>
      </div>
      <p className="tt-muted" style={{ fontSize: 13, marginTop: 0 }}>
        {t("dash.supportLimitHint", { amount: formatMoney(DEFAULT_SUPPORT_LIMIT, currency) })}
      </p>
      <form className="tt-prodform" onSubmit={submit}>
        <label className="tt-field" style={{ width: 180 }}>
          <span className="tt-mod-label">{t("dash.supportLimitLabel", { currency })}</span>
          <input className="tt-input" type="number" inputMode="decimal" min="0" max="1000000" step="1"
            value={value} onChange={e => setValue(e.target.value)} />
        </label>
        <div className="tt-prodform-actions">
          <button type="submit" className="tt-btn tt-btn-primary tt-btn-sm" disabled={saving}>
            {saving ? t("common.saving") : t("dash.supportLimitSave")}
          </button>
        </div>
      </form>
    </div>
  );
}

export { DEFAULT_SUPPORT_LIMIT };
