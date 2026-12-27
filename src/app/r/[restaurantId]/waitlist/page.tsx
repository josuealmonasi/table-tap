import { Suspense } from "react";
import { notFound } from "next/navigation";
import OrderingApp from "@/components/customer/OrderingApp.react-component";
import MenuSkeleton from "@/components/customer/MenuSkeleton.react-component";
import { loadPlaceIdentity } from "@/lib/place-identity";
import { loadCoverState, loadOrderingData } from "@/lib/ordering-data";
import { WAITLIST_KEY } from "@/lib/waitlist";

export const dynamic = "force-dynamic";

async function Menu({ restaurantId, waitKey }: { restaurantId: string; waitKey: string | null }) {
  const [data, identity] = await Promise.all([loadOrderingData(restaurantId), loadPlaceIdentity(restaurantId)]);
  if (!data.restaurant) notFound();
  return (
    <OrderingApp
      restaurant={data.restaurant}
      table={null}
      waitlist={{ key: waitKey }}
      categories={data.categories}
      items={data.items}
      extras={data.extras}
      extrasByProduct={data.extrasByProduct}
      combos={data.combos}
      promos={data.promos}
      ratings={data.ratings}
      closedNow={data.closedNow}
      dietaryTags={data.dietaryTags}
      identity={identity}
    />
  );
}

// /r/[restaurantId]/waitlist?k=<key> — the QR at the door. The group's place in
// line on top of a menu that can be read and not ordered from: ordering opens
// at the table staff sit them at, on that table's own page.
export default async function WaitlistPage({ params, searchParams }: {
  params: Promise<{ restaurantId: string }>;
  searchParams: Promise<{ k?: string | string[] }>;
}) {
  const [{ restaurantId }, { k }] = await Promise.all([params, searchParams]);
  const { exists, cover } = await loadCoverState(restaurantId);
  if (!exists) notFound();
  return (
    <Suspense fallback={<MenuSkeleton cover={cover} loyalty={false} />}>
      <Menu restaurantId={restaurantId} waitKey={typeof k === "string" && WAITLIST_KEY.test(k) ? k : null} />
    </Suspense>
  );
}
