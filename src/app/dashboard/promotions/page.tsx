import { requireManager } from "@/lib/page-guard";
import { ConfirmProvider } from "@/components/ui/ConfirmDialog.react-component";
import { can, cheapestWith } from "@/lib/plan";
import { allPlans, getPlan } from "@/lib/plan-server";
import PromotionsPanel from "@/components/dashboard/promotions/PromotionsPanel.react-component";

export const dynamic = "force-dynamic";

// /dashboard/promotions — combo bundles and quantity deals. Owner + manager,
// same audience as menus and settings; kitchen/waiter don't reach it.
export default async function PromotionsPage() {
  const membership = await requireManager();

  // What this tier includes is decided here, on the server, so a locked panel
  // can never be talked into rendering by the browser.
  const [plan, catalog] = await Promise.all([
    getPlan(membership.restaurant.id),
    allPlans(),
  ]);
  const couponsAllowed = plan ? can(plan.limits, "coupons") : false;
  // Promotions themselves are gated too, and nothing said so: the panel
  // offered "+ Nuevo combo" on a tier where /api/promotions answers 403.
  const promosAllowed = plan ? can(plan.limits, "promotions") : false;

  return (
    <ConfirmProvider>
      <PromotionsPanel
        restaurantId={membership.restaurant.id}
        currency={membership.restaurant.currency}
        timeZone={membership.restaurant.timezone ?? "America/Mexico_City"}
        couponsAllowed={couponsAllowed}
        promosAllowed={promosAllowed}
        promosUnlockWith={cheapestWith(catalog, "promotions", plan?.limits)?.plan ?? "servicio"}
        couponsUnlockWith={cheapestWith(catalog, "coupons", plan?.limits)?.plan ?? "casa"}
        isOwner={membership.role === "owner"}
      />
    </ConfirmProvider>
  );
}
