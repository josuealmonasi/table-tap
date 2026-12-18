"use client";

import { useT } from "@/lib/i18n/context";

interface PickupChoiceProps {
  /** True when "Para recoger" is chosen. */
  pickup: boolean;
  onChange: (pickup: boolean) => void;
}

/**
 * Ordering here or for pickup, asked side by side and answered by the diner.
 * Shown only when the restaurant takes a pickup right now, and only on the
 * restaurant's general link: a table never offers it.
 */
export default function PickupChoice({ pickup, onChange }: PickupChoiceProps) {
  const t = useT();
  return (
    <div className="tt-field tt-mb-3" role="group" aria-label={t("pickupOrder.choiceLabel")}>
      <span className="tt-mod-label">{t("pickupOrder.choiceLabel")}</span>
      <div className="tt-fulfilment-row">
        <button
          type="button"
          className={`tt-fulfilment-option ${pickup ? "" : "tt-fulfilment-option-on"}`}
          aria-pressed={!pickup}
          onClick={() => onChange(false)}
        >
          {t("pickupOrder.here")}
        </button>
        <button
          type="button"
          className={`tt-fulfilment-option ${pickup ? "tt-fulfilment-option-on" : ""}`}
          aria-pressed={pickup}
          onClick={() => onChange(true)}
        >
          {t("pickupOrder.pickup")}
        </button>
      </div>
    </div>
  );
}
