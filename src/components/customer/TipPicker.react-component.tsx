"use client";

import { useState } from "react";
import { formatMoney } from "@/lib/format";
import { tipFromPercent } from "@/lib/tip-base";
import { useT } from "@/lib/i18n/context";
import { Modal } from "@/components/ui/Modal.react-component";

interface TipPickerProps {
  currency: string;
  tipPct: number;
  /** An exact amount chosen via "Other" — overrides the percentage. */
  tipCustom: number | null;
  /**
   * The most this order can be tipped — the discounted subtotal, which is
   * what priceCart caps an exact tip at. Passed in so the chip shows what
   * will actually be charged: it used to show the typed figure, so a
   * mistyped MX$10,000 on a MX$1,445 bill displayed as MX$10,000 while the
   * total quietly used MX$1,416.20.
   */
  maxTip: number;
  /** Percentage base may exclude service while exact tips keep their existing cap. */
  tipBase?: number;
  /** Old split snapshots cannot safely supply a percentage base. */
  exactOnly?: boolean;
  onPresetTip: (pct: number) => void;
  onCustomTip: (amount: number | null) => void;
}

/** Tip chips (presets + "Other" with an exact-amount dialog). */
export default function TipPicker({
  currency,
  tipPct,
  tipCustom,
  maxTip,
  tipBase = maxTip,
  exactOnly = false,
  onPresetTip,
  onCustomTip,
}: TipPickerProps) {
  const t = useT();
  const [asking, setAsking] = useState(false);
  const [draft, setDraft] = useState("");

  function confirmCustom(e: React.FormEvent): void {
    e.preventDefault();
    // Checked here as well as in priceCart. The engine protects the charge;
    // keeping an oversized entry open lets the diner correct it first.
    //
    // Deliberately not a `max` on the input: that blocks submission with the
    // browser's own message, which follows the browser's language rather than
    // the one the diner chose here. The limit is stated above the field in
    // our copy instead. A larger tip stays here for the diner to correct.
    // The same holds for a negative one: `min` showed an English message in
    // the Spanish checkout, so the form skips the browser's checks entirely.
    const amount = +(Number(draft) || 0).toFixed(2);
    if (!Number.isFinite(amount) || amount < 0 || amount > maxTip) return;
    onCustomTip(amount > 0 ? amount : null);
    setAsking(false);
  }

  return (
    <div className="tt-mb-5">
      <div className="tt-mod-label">{t("tip.prompt")}</div>
      <div className="tt-tip-row">
        {(exactOnly ? [0] : [0, 10, 15, 20]).map(pct => (
          <button
            key={pct}
            type="button"
            className={`tt-tip-chip ${tipCustom === null && tipPct === pct ? "tt-tip-chip-active" : ""}`}
            onClick={() => onPresetTip(pct)}
          >
            {pct === 0 ? t("tip.none") : `${pct}%`}
            {/* A percentage is not an amount, and the diner is deciding how
                much to give — "15%" of a bill they have not added up is a
                number they cannot feel. The figure comes from the same
                function that charges it, on the same base, so the chip and
                the total can never disagree. Nothing to print on a cart worth
                nothing, and 0% of anything is not news. */}
            {pct > 0 && tipBase > 0 && (
              <span className="tt-tip-amount">
                {formatMoney(tipFromPercent(tipBase, pct), currency)}
              </span>
            )}
          </button>
        ))}
        <button
          type="button"
          className={`tt-tip-chip ${tipCustom !== null ? "tt-tip-chip-active" : ""}`}
          onClick={() => {
            setDraft(tipCustom !== null ? String(tipCustom) : "");
            setAsking(true);
          }}
        >
          {tipCustom !== null
            ? formatMoney(Math.min(tipCustom, maxTip), currency)
            : t("tip.other")}
        </button>
      </div>

      <Modal
        open={asking}
        onClose={() => setAsking(false)}
        maxWidth={360}
        label={t("tip.amountTitle")}
      >
        <h3 className="tt-serif tt-mt-0 tt-mb-2">
          {t("tip.amountTitle")}
        </h3>
        <p className="tt-muted tt-mt-0 tt-text-13">
          {t("tip.amountPrompt")}
        </p>
        <p className="tt-muted tt-mt-0 tt-text-12">
          {t("tip.max", { max: formatMoney(maxTip, currency) })}
        </p>
        <form onSubmit={confirmCustom} noValidate>
          <input
            className="tt-input"
            type="number"
            inputMode="decimal"
            step="0.01"
            placeholder="0.00"
            value={draft}
            onChange={e => setDraft(e.target.value)}
            autoFocus
            required
          />
          {Number(draft) < 0 && <p className="tt-field-error" role="alert">{t("tip.negative")}</p>}
          {Number(draft) > maxTip && <p className="tt-field-error" role="alert">{t("tip.tooLarge", { max: formatMoney(maxTip, currency) })}</p>}
          <div
            className="tt-flex tt-justify-end tt-gap-2 tt-mt-4"
          >
            <button
              type="button"
              className="tt-btn tt-btn-ghost tt-btn-sm"
              onClick={() => setAsking(false)}
            >
              {t("tip.cancel")}
            </button>
            <button type="submit" className="tt-btn tt-btn-primary tt-btn-sm">
              {t("tip.confirm")}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
