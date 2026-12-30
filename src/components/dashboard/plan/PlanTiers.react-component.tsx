"use client";

import { useState } from "react";
import { formatMoney } from "@/lib/format";
import { isSelfServe } from "@/lib/billing";
import { can, launchSaving, planLabel, type PlanLimits, type PlanName } from "@/lib/plan";
import { useT } from "@/lib/i18n/context";
import { useToast } from "@/components/ui/Toast.react-component";
import { useConfirm } from "@/components/ui/ConfirmDialog.react-component";
import { currentPrice, foundingOpen, slotsLeft } from "@/lib/founding";
import { intervalPrice, monthlyOffer, YEAR_IN_MONTHS, type BillingInterval, type OwnSubscription } from "@/lib/plan-interval";
import IntervalChoice from "./IntervalChoice.react-component";
import { CheckIcon } from "@/components/ui/icons.react-component";
import { planDescription } from "@/lib/plan-description";
import { planIncludes } from "@/lib/plan-includes";

/**
 * The tiers, with the one they are on marked and the rest priced.
 *
 * Every card says what it holds rather than only what it costs — the question
 * an owner is actually asking is "does this fit my restaurant", and a column
 * of prices does not answer it.
 */
export default function PlanTiers({
  catalog,
  current,
  trialing = false,
  currency,
  foundingNumber,
  foundersTaken,
  subscribedPrice = null,
  subscribedInterval = "month",
  hasSubscription = false,
}: {
  catalog: PlanLimits[];
  current: PlanName;
  trialing?: boolean;
  currency: string;
  foundingNumber: number | null;
  foundersTaken: number;
  /** What Stripe charges them on their own plan, once there is a subscription. */
  subscribedPrice?: number | null;
  subscribedInterval?: BillingInterval;
  /** Stripe is billing them now, so a choice here charges the saved card. */
  hasSubscription?: boolean;
}) {
  const t = useT();
  const toast = useToast();
  const confirm = useConfirm();
  const [busy, setBusy] = useState<PlanName | null>(null);
  const [interval, chooseInterval] = useState<BillingInterval>(subscribedInterval);

  const isFounder = foundingNumber !== null;
  const left = slotsLeft(foundersTaken);
  const stillOpen = foundingOpen(foundersTaken);
  const own: OwnSubscription | null = hasSubscription && subscribedPrice !== null
    ? { plan: current, price: subscribedPrice, interval: subscribedInterval, founder: isFounder }
    : null;
  const per = t(interval === "year" ? "plan.perYear" : "plan.perMonth");

  /** Checkout shows the amount before charging. A subscriber's saved card is charged at once, so ask here. */
  async function agrees(plan: PlanName, price: number): Promise<boolean> {
    if (!hasSubscription) return true;
    const message = trialing ? "plan.changeTrial" : interval === subscribedInterval ? "plan.changeSame" : "plan.changeInterval";
    return await confirm({
      // Same plan, other interval: "Change to Casa?" would ask a Casa owner nothing.
      title: plan === current && !trialing
        ? t(interval === "year" ? "plan.changeToYear" : "plan.changeToMonth")
        : t("plan.changeTitle", { plan: planLabel(plan) }),
      message: t(message, { price: `${formatMoney(price, "MXN")}${per}` }),
      confirmLabel: t("plan.changeYes"),
    });
  }

  async function subscribe(plan: PlanName, price: number): Promise<void> {
    if (!(await agrees(plan, price))) return;
    const shownCents = Math.round(price * 100);
    setBusy(plan);
    try {
      const res = await fetch("/api/billing/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // The price shown: founding or regular. The server refuses if it changed (E3).
        body: JSON.stringify({ plan, founding: stillOpen, shownCents, interval }),
      });
      const data = await res.json();
      // Stripe's own page takes it from here — the card never touches this app.
      if (data.url) window.location.href = data.url;
      else {
        toast(data.error ?? t("notice.generic"), "error");
        setBusy(null);
      }
    } catch {
      toast(t("notice.network"), "error");
      setBusy(null);
    }
  }

  return (
    <div className="tt-section">
      <div className="tt-section-head">
        <h3 className="tt-serif tt-m-0">
          {t("plan.tiersTitle")}
        </h3>
        <span className="tt-muted tt-text-12">
          {t("plan.tiersHint")}
        </span>
      </div>

      {/* Founder: the promise is that the price never rises, not that it is
          cheap today. Whoever already is one is told their number — it is the
          receipt. */}
      {isFounder ? (
        <p className="tt-founding tt-founding-locked">
          <strong>{t("plan.foundingYou", { n: foundingNumber })}</strong>{" "}
          {t("plan.foundingYouBody")}
        </p>
      ) : stillOpen ? (
        <p className="tt-founding">
          <strong>{t("plan.foundingLeft", { n: left })}</strong>{" "}
          {t("plan.foundingLeftBody")}
        </p>
      ) : null}

      <IntervalChoice interval={interval} onChange={chooseInterval} />

      <div className="tt-tier-grid">
        {catalog.map(tier => {
          const isCurrent = tier.plan === current;
          // Grupo is a conversation, so it only ever quotes its month.
          const cadence: BillingInterval = isSelfServe(tier.plan) ? interval : "month";
          const listed = intervalPrice(currentPrice(tier, foundersTaken), cadence);
          const price = intervalPrice(monthlyOffer(tier, foundersTaken, own), cadence);
          const onThis = isCurrent && !trialing && (!hasSubscription || subscribedInterval === cadence);
          const saving = cadence === "year" ? price / YEAR_IN_MONTHS * 12 - price : 0;
          // Their own plan reads what they pay: a founder's price stays put
          // when the catalogue's rises.
          const shown = onThis && subscribedPrice !== null && subscribedInterval === cadence ? subscribedPrice : price;
          return (
            <div
              key={tier.plan}
              className={`tt-tier ${isCurrent ? "tt-tier-current" : ""}`}
              aria-current={isCurrent ? "true" : undefined}
            >
              <div className="tt-tier-head">
                <strong className="tt-serif tt-tier-name">{planLabel(tier.plan)}</strong>
                {isCurrent && <span className="tt-tier-badge">{t("plan.current")}</span>}
                {/* Nobody can buy this one yet, and one login still belongs to
                    exactly one restaurant. Saying so is better than letting an
                    owner ask for it and find out from us. */}
                {tier.plan === "grupo" && !isCurrent && (
                  <span className="tt-tier-badge tt-tier-soon">{t("plan.soon")}</span>
                )}
              </div>
              <p className="tt-tier-desc">{planDescription(t, tier)}</p>

              <div className="tt-tier-price">
                {/* "desde", because a multi-site price depends on how many
                    sites — quoting one number we cannot honour is worse than
                    admitting it is a conversation. */}
                {tier.plan === "grupo" && (
                  <span className="tt-tier-from">{t("plan.from")} </span>
                )}
                {tier.monthly_price === 0
                  ? t("plan.free")
                  : formatMoney(shown, "MXN")}
                {tier.monthly_price > 0 && (
                  <>
                    <span className="tt-tier-per">{t(cadence === "year" ? "plan.perYear" : "plan.perMonth")}</span>
                    {/* The checkout charges exactly this number, so any IVA is
                        already inside it. The terms say the same. */}
                    <span className="tt-tier-vat">{t("plan.vatIncluded")}</span>
                  </>
                )}
              </div>

              {saving > 0 && <p className="tt-tier-launch tt-save">{t("plan.yearSaving", { saving: formatMoney(saving, "MXN") })}</p>}

              {/* What it will cost once the founding places run out, struck
                  through beside what is paid today. The strike-through says
                  something true: it is the price for whoever arrives next, not
                  a number invented to make the one above look cheap. */}
              {isCurrent && isFounder && shown < listed ? (
                <p className="tt-tier-launch">
                  <s>{formatMoney(listed, "MXN")}</s>{" "}
                  <span className="tt-save">{t("plan.foundingLocked")}</span>
                </p>
              ) : stillOpen && launchSaving(tier) > 0 && (
                <p className="tt-tier-launch">
                  <s>{formatMoney(intervalPrice(tier.list_price ?? 0, cadence), "MXN")}</s>{" "}
                  <span className="tt-save">
                    {isFounder ? t("plan.foundingLocked") : t("plan.foundingPrice")}
                  </span>
                </p>
              )}

              {/* Every peso a restaurant pays, named. The card fee is not ours
                  and we do not collect it, but hiding it is what makes an owner
                  feel they were not told the whole thing. */}
              <ul className="tt-tier-costs">
                <li>
                  {tier.order_fee > 0
                    ? t("plan.orderFee", { fee: formatMoney(tier.order_fee, currency) })
                    : t("plan.noOrderFee")}
                </li>
                {tier.fee_cap ? (
                  <li className="tt-save">
                    {t("plan.feeCap", { cap: formatMoney(tier.fee_cap, currency) })}
                  </li>
                ) : null}
                {/* Caja takes no card through us — its card sales are on the
                    restaurant's own terminal — so Stripe's fee is not its to pay. */}
                {can(tier, "onlineOrdering") && <li className="tt-muted">{t("plan.stripeFee")}</li>}
                {can(tier, "pos") && <li className="tt-save">{t("plan.ownTerminal")}</li>}
              </ul>

              <ul className="tt-tier-list">
                {planIncludes(tier, t).map(line => (
                  <li key={line}>
                    <CheckIcon size={14} weight="bold" aria-hidden="true" />
                    {line}
                  </li>
                ))}
              </ul>

              {onThis ? (
                <button className="tt-btn tt-btn-ghost" disabled>
                  {t("plan.current")}
                </button>
              ) : isSelfServe(tier.plan) ? (
                <button
                  className="tt-btn tt-btn-primary"
                  disabled={busy !== null}
                  onClick={() => subscribe(tier.plan, price)}
                >
                  {t(busy === tier.plan ? "plan.opening" : !isCurrent || trialing ? "plan.choose" : interval === "year" ? "plan.toYear" : "plan.toMonth")}
                </button>
              ) : (
                // Carta is what a lapsed subscription lands on rather than
                // something to buy; Grupo is a conversation before it is a
                // card. Neither has a button that would do anything honest.
                <p className="tt-muted tt-tier-note">
                  {tier.plan === "carta" ? t("plan.freeNote") : t("plan.contactNote")}
                </p>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
