"use client";

import { useT } from "@/lib/i18n/context";
import type { BillingInterval } from "@/lib/plan-interval";

interface IntervalChoiceProps {
  interval: BillingInterval;
  onChange: (interval: BillingInterval) => void;
}

/** By the month or by the year: every price below follows this. */
export default function IntervalChoice({ interval, onChange }: IntervalChoiceProps) {
  const t = useT();
  return (
    <div className="tt-plan-interval">
      <div className="tt-plan-interval-row" role="radiogroup" aria-label={t("plan.intervalLabel")}>
        {(["month", "year"] as const).map(option => (
          <button
            type="button"
            key={option}
            role="radio"
            aria-checked={interval === option}
            className={`tt-chip${interval === option ? " tt-chip-on" : ""}`}
            onClick={() => onChange(option)}
          >
            {t(`plan.interval.${option}`)}
          </button>
        ))}
      </div>
      {interval === "year" && <p className="tt-muted tt-m-0 tt-text-13">{t("plan.yearNote")}</p>}
    </div>
  );
}
