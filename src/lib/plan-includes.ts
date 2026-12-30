import { can, type PlanLimits } from "@/lib/plan";

type Translate = (key: string, vars?: Record<string, string | number>) => string;

/** The line under a tier's price: what it holds, in the order an owner asks. */
export function planIncludes(limits: PlanLimits, t: Translate): string[] {
  // Zero is a different sentence, not a smaller number: a tick beside
  // "0 tables" reads as a joke. The free tier says what it IS instead.
  const cap = (n: number | null, key: string) =>
    n === null
      ? t(`plan.tier.${key}Unlimited`)
      : n === 0
        ? t(`plan.tier.${key}None`)
        : t(`plan.tier.${key}`, { n });

  // Caja has no tables and no ordering from the phone, so "a QR for the whole
  // place" would promise the one thing it does not do. It says what it is.
  const lines = can(limits, "onlineOrdering")
    ? [cap(limits.max_tables, "tables"), cap(limits.max_staff, "staff")]
    : [t("plan.tier.register"), t("plan.tier.viewOnlyMenu"), cap(limits.max_staff, "staff")];
  // Support's seats are their own line: they are not the team's logins.
  if (limits.max_support) lines.push(t("plan.tier.support", { n: limits.max_support }));
  if (limits.allows_deferred_payment) lines.push(t("plan.tier.deferredPayment"));
  if (limits.allows_pickup) lines.push(t("plan.tier.pickup"));
  if (limits.allows_waitlist) lines.push(t("plan.tier.waitlist"));
  if (limits.allows_menu_schedules) lines.push(t("plan.tier.schedules"));
  if (limits.allows_inventory) lines.push(t("plan.tier.inventory"));
  if (limits.allows_promotions) lines.push(t("plan.tier.promotions"));
  if (limits.allows_coupons) lines.push(t("plan.tier.coupons"));
  if (limits.allows_staff_discounts) lines.push(t("plan.tier.staffDiscounts"));
  if (limits.allows_loyalty) lines.push(t("plan.tier.loyalty"));
  if (limits.allows_open_accounts) lines.push(t("plan.tier.accounts"));
  if (limits.allows_costs) lines.push(t("plan.tier.costs"));
  return lines;
}
