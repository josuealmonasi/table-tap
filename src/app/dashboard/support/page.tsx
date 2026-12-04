import { redirect } from "next/navigation";
import { requireMembership } from "@/lib/page-guard";
import { SUPPORTS } from "@/lib/membership";
import { readSupportQueue } from "@/lib/support-queue-read";
import Breadcrumb from "@/components/layout/Breadcrumb";
import SupportQueue from "@/components/dashboard/SupportQueue";
import { ConfirmProvider } from "@/components/ui/ConfirmDialog";

export const dynamic = "force-dynamic";

/** Support's own screen (backlog 114): the requests it decides, first come first served. */
export default async function SupportPage() {
  const { restaurant, role } = await requireMembership("/dashboard/support");
  if (!SUPPORTS(role)) redirect("/dashboard");
  const { items, limit } = await readSupportQueue(restaurant.id, restaurant.currency);
  return <div className="tt-dash"><div className="container">
    <header className="tt-dash-head"><Breadcrumb trail={[{ labelKey: "support.title" }]} /></header>
    <ConfirmProvider>
      <SupportQueue items={items} limit={limit} currency={restaurant.currency} />
    </ConfirmProvider>
  </div></div>;
}
