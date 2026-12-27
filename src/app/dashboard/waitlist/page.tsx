import { redirect } from "next/navigation";
import Breadcrumb from "@/components/layout/Breadcrumb.react-component";
import PlanLock from "@/components/dashboard/plan/PlanLock.react-component";
import WaitlistOff from "@/components/dashboard/waitlist/WaitlistOff.react-component";
import WaitlistPanel from "@/components/dashboard/waitlist/WaitlistPanel.react-component";
import { ConfirmProvider } from "@/components/ui/ConfirmDialog.react-component";
import { MANAGES, SETTLES } from "@/lib/membership";
import { requireMembership } from "@/lib/page-guard";
import { pageOrigin } from "@/lib/page-origin";
import { can, cheapestWith } from "@/lib/plan";
import { allPlans, getPlan } from "@/lib/plan-server";
import { readWaitlistBoard, waitlistOpen, waitlistQr } from "@/lib/waitlist-server";

export const dynamic = "force-dynamic";

/**
 * /dashboard/waitlist — who is waiting for a table, and the QR they scan. The
 * whole team shows the QR; the list itself is the floor's, so the kitchen gets
 * the QR alone.
 */
export default async function WaitlistPage() {
  const membership = await requireMembership();
  if (membership.role === "support") redirect("/dashboard/support");
  const { restaurant, role } = membership;
  const plan = await getPlan(restaurant.id);
  const allowed = plan ? can(plan.limits, "waitlist") : false;
  const open = allowed && await waitlistOpen(restaurant.id);
  let body;
  if (!allowed) {
    const unlocks = cheapestWith(await allPlans(), "waitlist", plan?.limits);
    body = <PlanLock feature="waitlist" unlocksWith={unlocks?.plan ?? "servicio"} isOwner={role === "owner"} />;
  } else if (!open) {
    body = <WaitlistOff canSwitchOn={MANAGES(role)} />;
  } else {
    const [qr, board] = await Promise.all([
      waitlistQr(restaurant.id, await pageOrigin()),
      SETTLES(role) ? readWaitlistBoard(restaurant.id) : null,
    ]);
    body = <ConfirmProvider><WaitlistPanel restaurantName={restaurant.name} canSetSeats={MANAGES(role)} initial={{ open, qr, board }} /></ConfirmProvider>;
  }
  return (
    <div className="tt-dash">
      <div className="container" id="waitlist-page">
        <header className="tt-dash-head">
          <Breadcrumb trail={[{ labelKey: "nav.dashboard", href: "/dashboard" }, { labelKey: "nav.waitlist" }]} />
        </header>
        {body}
      </div>
    </div>
  );
}
