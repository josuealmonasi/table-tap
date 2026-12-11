import { redirect } from "next/navigation";
import { requireMembership } from "@/lib/page-guard";
import { SUPPORTS } from "@/lib/membership";
import { readSupportQueue } from "@/lib/support-queue-read";
import { readSupportRecords } from "@/lib/support-records-read";
import { currentUser } from "@/lib/current-user";
import Breadcrumb from "@/components/layout/Breadcrumb.react-component";
import SupportQueue from "@/components/dashboard/SupportQueue.react-component";
import SupportRecords from "@/components/dashboard/SupportRecords.react-component";
import { ConfirmProvider } from "@/components/ui/ConfirmDialog.react-component";
import CardLookup from "@/components/dashboard/loyalty/CardLookup.react-component";
import { getPlan } from "@/lib/plan-server";
import { loyaltyOn } from "@/lib/loyalty/server";

export const dynamic = "force-dynamic";

/** Support's own screen (backlog 114): the requests it decides, first come first served, the visit card's stamps by hand, then what it may read. */
export default async function SupportPage() {
  const { restaurant, role } = await requireMembership("/dashboard/support");
  if (!SUPPORTS(role)) redirect("/dashboard");
  const user = await currentUser();
  const [{ items, limit }, records, plan] = await Promise.all([
    readSupportQueue(restaurant.id, restaurant.currency),
    readSupportRecords(restaurant.id, user?.email ?? "", user?.id ?? null),
    getPlan(restaurant.id),
  ]);
  // The visit card only while it runs: a paused or untiered program has no
  // stamps for Support to fix, and a lookup it could not act on is a promise.
  const cards = await loyaltyOn(restaurant.id, plan?.limits ?? null);
  return <div className="tt-dash"><div className="container">
    <header className="tt-dash-head"><Breadcrumb trail={[{ labelKey: "support.title" }]} /></header>
    <ConfirmProvider>
      <SupportQueue items={items} limit={limit} currency={restaurant.currency} />
      {cards && <CardLookup active support />}
    </ConfirmProvider>
    <SupportRecords records={records} currency={restaurant.currency} />
  </div></div>;
}
