"use client";

import { useLocale, useT } from "@/lib/i18n/context";
import { dateLocale, formatMoney } from "@/lib/format";
import { tipDates, type MyTip } from "@/lib/tip-split";

/** A team member's own part of each split. */
export default function MyTips({ tips, timeZone }: { tips: MyTip[]; timeZone: string }) {
  const t = useT();
  const { locale } = useLocale();
  return (
    <div className="tt-section tt-profile-section">
      <div className="tt-section-head">
        <h3 className="tt-serif tt-m-0">{t("tips.mine")}</h3>
      </div>
      <p className="tt-muted tt-text-13 tt-mt-0">{t("tips.mineHint")}</p>
      <div className="tt-cashbox-sum" role="table" aria-label={t("tips.mine")}>
        {tips.map(tip => (
          <div key={tip.id} className="tt-cashbox-line" role="row">
            <span role="cell">{tipDates({ ...tip, period: tip.period === "shift" ? "day" : tip.period }, dateLocale(locale), timeZone)}</span>
            <span role="cell">{formatMoney(tip.amountCents / 100, tip.currency)}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
