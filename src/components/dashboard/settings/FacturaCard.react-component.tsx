"use client";

import { useState, type FormEvent } from "react";
import type { SettingsInput } from "@/hooks/useSettings";
import { useT } from "@/lib/i18n/context";
import { FACTURA_CONTACT_MAX } from "@/lib/facturas/intake";
import SettingsToggle from "./SettingsToggle.react-component";

interface FacturaCardProps {
  enabled: boolean;
  contact: string;
  saving: boolean;
  save: (input: Partial<SettingsInput>) => Promise<boolean>;
}

/** Whether customers ask for their invoice here, and where to send them when they do not. */
export default function FacturaCard({ enabled, contact, saving, save }: FacturaCardProps) {
  const t = useT();
  const [open, setOpen] = useState(enabled);
  const [value, setValue] = useState(contact);

  async function toggle(next: boolean): Promise<void> {
    setOpen(next);
    if (!(await save({ factura_requests_enabled: next }))) setOpen(!next);
  }

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    await save({ factura_contact: value.trim() || null });
  }

  return (
    <div className="tt-section" data-settings-card="facturas">
      <div className="tt-section-head">
        <h3 className="tt-serif tt-m-0">{t("dash.facturaTitle")}</h3>
      </div>
      <SettingsToggle title={t("dash.facturaToggle")} hint={t("dash.facturaToggleHint")}
        checked={open} disabled={saving} onChange={toggle} />
      {!open && <form className="tt-prodform" onSubmit={submit}>
        <label className="tt-field">
          <span className="tt-mod-label">{t("dash.facturaContact")}</span>
          <input className="tt-input" value={value} maxLength={FACTURA_CONTACT_MAX} onChange={event => setValue(event.target.value)} />
        </label>
        <p className="tt-muted tt-text-12 tt-m-0">{t("dash.facturaContactHint")}</p>
        <div className="tt-prodform-actions">
          <button type="submit" className="tt-btn tt-btn-primary tt-btn-sm" disabled={saving}>
            {saving ? t("common.saving") : t("dash.facturaContactSave")}
          </button>
        </div>
      </form>}
    </div>
  );
}
