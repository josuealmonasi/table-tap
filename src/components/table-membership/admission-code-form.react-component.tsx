"use client";

import { useState, type FormEvent } from "react";
import { useT } from "@/lib/i18n/context";
import { requestPhoneMembership } from "@/lib/table-member-client";

interface AdmissionCodeFormProps {
  restaurantId: string;
  tableId: string;
  onAdmitted: () => void;
}

export default function AdmissionCodeForm({ restaurantId, tableId, onAdmitted }: AdmissionCodeFormProps) {
  const t = useT();
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  async function redeem(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (busy) return;
    setFailed(false);
    setBusy(true);
    try {
      const state = await requestPhoneMembership(restaurantId, tableId, undefined, code.trim());
      if (state.status !== "approved" || state.provisional) throw new Error("Admission refused");
      setCode("");
      onAdmitted();
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="tt-field tt-mt-4" onSubmit={redeem}>
      <label className="tt-field">
        <span className="tt-mod-label">{t("join.staffCode")}</span>
        <input className="tt-input" value={code} onChange={event => setCode(event.target.value)}
          maxLength={12} autoComplete="one-time-code" required pattern="[0-9a-fA-F]{12}" />
      </label>
      {/* 12px from the field above it, as the layout audit asks of a field stacked
          over a button: the field's own gap is 8px. */}
      <button className="tt-btn tt-btn-outline tt-btn-sm tt-mt-1" type="submit" disabled={busy}>{t("join.useCode")}</button>
      {failed && <p role="alert">{t("join.invalidCode")}</p>}
    </form>
  );
}
