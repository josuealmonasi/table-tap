import { redirect } from "next/navigation";
import { requireMembership } from "@/lib/page-guard";
import { SUPPORTS } from "@/lib/membership";
import { readSupportQueue } from "@/lib/support-queue-read";
import { readSupportRecords } from "@/lib/support-records-read";
import { currentUser } from "@/lib/current-user";
import Breadcrumb from "@/components/layout/Breadcrumb";
import SupportQueue from "@/components/dashboard/SupportQueue";
import SupportRecords from "@/components/dashboard/SupportRecords";
import { ConfirmProvider } from "@/components/ui/ConfirmDialog";

export const dynamic = "force-dynamic";

/** Support's own screen (backlog 114): the requests it decides, first come first served, then what it may read. */
export default async function SupportPage() {
  const { restaurant, role } = await requireMembership("/dashboard/support");
  if (!SUPPORTS(role)) redirect("/dashboard");
  const user = await currentUser();
  const [{ items, limit }, records] = await Promise.all([
    readSupportQueue(restaurant.id, restaurant.currency),
    readSupportRecords(restaurant.id, user?.email ?? ""),
  ]);
  return <div className="tt-dash"><div className="container">
    <header className="tt-dash-head"><Breadcrumb trail={[{ labelKey: "support.title" }]} /></header>
    <ConfirmProvider>
      <SupportQueue items={items} limit={limit} currency={restaurant.currency} />
    </ConfirmProvider>
    <SupportRecords records={records} currency={restaurant.currency} />
  </div></div>;
}
