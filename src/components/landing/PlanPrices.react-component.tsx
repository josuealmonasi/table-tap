import Link from "next/link";
import { CheckIcon } from "@/components/ui/icons.react-component";
import { formatMoney } from "@/lib/format";
import { currentPrice, foundingOpen, slotsLeft } from "@/lib/founding";
import { intervalPrice } from "@/lib/plan-interval";
import { can, planLabel, type PlanLimits } from "@/lib/plan";
import { planDescription } from "@/lib/plan-description";
import { planIncludes } from "@/lib/plan-includes";

interface PlanPricesProps {
  t: (key: string, vars?: Record<string, string | number>) => string;
  /** The plans on sale, from the same rows the checkout charges. */
  plans: PlanLimits[];
  foundersTaken: number;
}

/** What each plan costs and holds, for somebody without an account. */
export default function PlanPrices({ t, plans, foundersTaken }: PlanPricesProps) {
  return (
    <>
      {foundingOpen(foundersTaken) && (
        <p className="tt-founding">
          <strong>{t("plan.foundingLeft", { n: slotsLeft(foundersTaken) })}</strong> {t("plan.foundingLeftBody")}
        </p>
      )}
      <div className="tt-tier-grid">
        {plans.map(plan => (
          <div key={plan.plan} className="tt-tier">
            <h3 className="tt-serif tt-tier-name tt-m-0">{planLabel(plan.plan)}</h3>
            <p className="tt-tier-desc">{planDescription(t, plan)}</p>
            <div className="tt-tier-price">
              {plan.monthly_price === 0 ? t("plan.free") : formatMoney(currentPrice(plan, foundersTaken), "MXN")}
              {plan.monthly_price > 0 && (
                <>
                  <span className="tt-tier-per">{t("plan.perMonth")}</span>
                  <span className="tt-tier-vat">{t("plan.vatIncluded")}</span>
                </>
              )}
            </div>
            {plan.monthly_price > 0 && (
              <p className="tt-tier-launch tt-save">
                {t("landing.planYear", { price: formatMoney(intervalPrice(currentPrice(plan, foundersTaken), "year"), "MXN") })}
              </p>
            )}
            <ul className="tt-tier-costs">
              <li>{plan.order_fee > 0 ? t("plan.orderFee", { fee: formatMoney(plan.order_fee, "MXN") }) : t("plan.noOrderFee")}</li>
              {plan.fee_cap ? <li>{t("plan.feeCap", { cap: formatMoney(plan.fee_cap, "MXN") })}</li> : null}
              {can(plan, "onlineOrdering") && <li className="tt-muted">{t("plan.stripeFee")}</li>}
            </ul>
            <ul className="tt-tier-list">
              {planIncludes(plan, t).map(line => (
                <li key={line}>
                  <CheckIcon size={14} weight="bold" aria-hidden="true" />
                  {line}
                </li>
              ))}
            </ul>
            <Link className={`tt-btn ${plan.plan === "servicio" ? "tt-btn-primary" : "tt-btn-outline"}`} href="/signup" aria-label={`${t("landing.planStart")}: ${planLabel(plan.plan)}`}>
              {t("landing.planStart")}
            </Link>
          </div>
        ))}
      </div>
      <p className="tt-muted tt-start-note">{t("landing.planGroup")}</p>
    </>
  );
}
