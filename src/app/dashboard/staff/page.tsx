import { requireOwner } from "@/lib/page-guard";
import { ConfirmProvider } from "@/components/ui/ConfirmDialog.react-component";
import StaffPanel from "@/components/dashboard/staff/StaffPanel.react-component";
import { getPlan } from "@/lib/plan-server";
import { assignableRoles } from "@/lib/plan";

export const dynamic = "force-dynamic";

// /dashboard/staff — owner-only: manage staff logins for the orders board.
export default async function StaffPage() {
  const membership = await requireOwner();
  // Only the roles this tier has a screen for, the same list the route checks.
  const limits = (await getPlan(membership.restaurant.id))?.limits;
  const roles = assignableRoles(limits);

  return (
    <ConfirmProvider>
      {/* The activity log moved to Cuentas abiertas: it records money that
          moved — cash collected, debts written off, promotions applied — and
          only lived here because it began as "who touched which login". */}
      <StaffPanel restaurantId={membership.restaurant.id} roles={roles} supportSeats={limits?.max_support ?? 0} />
    </ConfirmProvider>
  );
}
