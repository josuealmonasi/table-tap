"use client";

import useSWR from "swr";
import type { DeskPickup } from "@/lib/pickup-desk";

async function readDesk(url: string): Promise<DeskPickup[]> {
  try {
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) throw new Error(`pickup desk ${res.status}`);
    return ((await res.json()) as { pickups: DeskPickup[] }).pickups;
  } catch (cause) {
    throw new Error("Pickup desk unavailable", { cause });
  }
}

/**
 * The paid pickups still to hand over. `order_pickups` is server-only, so the
 * desk asks the route rather than listening to a table: every 15 seconds, and
 * again whenever the screen comes back into view.
 */
export function usePickupDesk(restaurantId: string): {
  pickups: DeskPickup[];
  failed: boolean;
  refresh: () => Promise<unknown>;
  drop: (orderId: string) => void;
} {
  const { data, error, mutate } = useSWR(["/api/pickups", restaurantId], ([url]) => readDesk(url), {
    refreshInterval: 15_000,
    revalidateOnFocus: true,
  });
  return {
    pickups: data ?? [],
    failed: Boolean(error) && !data,
    refresh: () => mutate(),
    // Optimistic: a handed-over or decided pickup leaves the list at once.
    drop: orderId => void mutate(current => current?.filter(p => p.orderId !== orderId), { revalidate: true }),
  };
}
