"use client";
import { useLocale, useT } from "@/lib/i18n/context";
import { dateLocale } from "@/lib/format";
import { heldShiftMisfit, type HeldShiftChoice, type HeldShiftOption } from "@/lib/held-shift";

interface HeldShiftPickerProps {
  shifts: HeldShiftChoice | null;
  /** The sale's confirmed currency and time: a shift that cannot take them is shown, but not offered. */
  currency: string;
  at: string;
  value: string | null;
  onChange: (id: string) => void;
}

/**
 * The shift a held cash sale is recorded in, confirmed by the manager: the one
 * its till had open when it took the money, or the one open now (bl39 finding 2).
 */
export default function HeldShiftPicker({ shifts, currency, at, value, onChange }: HeldShiftPickerProps) {
  const t = useT();
  const { locale } = useLocale();
  const when = (at: string) => new Date(at).toLocaleString(dateLocale(locale));
  const taken = shifts?.taken?.closed_at ? shifts.taken : null;
  const open = shifts?.open ?? null;
  if (!taken && !open) return <p className="tt-field-error" role="alert">{t("recovery.shiftNone")}</p>;
  const option = (shift: HeldShiftOption, label: string) => {
    const misfit = heldShiftMisfit(shift, currency, at);
    return <label style={{ display: "block" }}>
      <input type="radio" name="held-shift" disabled={misfit !== null} checked={misfit === null && value === shift.id} onChange={() => onChange(shift.id)} />{" "}
      {label}{misfit && <span className="tt-muted">{" — "}{t(`recovery.shiftMisfit.${misfit}`, { currency: shift.currency })}</span>}
    </label>;
  };
  return <fieldset className="tt-field">
    <legend>{t("recovery.shift")}</legend>
    {taken && option(taken, t("recovery.shiftTaken", { from: when(taken.opened_at), to: when(taken.closed_at!) }))}
    {open && option(open, t("recovery.shiftOpen", { from: when(open.opened_at) }))}
    {![taken, open].some(s => s && heldShiftMisfit(s, currency, at) === null) && <p className="tt-field-error" role="alert">{t("recovery.shiftNone")}</p>}
    <p className="tt-muted">{t("recovery.shiftHelp")}</p>
  </fieldset>;
}
