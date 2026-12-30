"use client";

import { useT } from "@/lib/i18n/context";

/** The largest table the database accepts. */
const SEATS_MAX = 99;

/** What is stored for what was typed: a whole number of seats, or none given. */
export function seatsValue(text: string): number | null {
  const n = Math.round(Number(text));
  return text.trim() === "" || !Number.isFinite(n) || n < 1 ? null : Math.min(SEATS_MAX, n);
}

/** How many people a table seats: what the waitlist needs to say who fits. */
export default function SeatsField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const t = useT();
  return (
    <label className="tt-field">
      <span className="tt-mod-label">{t("waitlist.seatsField")}</span>
      <input className="tt-input" type="number" inputMode="numeric" min={1} max={SEATS_MAX} value={value} onChange={e => onChange(e.target.value)} />
      <span className="tt-muted tt-text-12">{t("waitlist.seatsFieldHint")}</span>
    </label>
  );
}
