"use client";

import useSWR from "swr";
import type { PickupOutcome } from "@/lib/pickup-desk";

async function readOutcomes(url: string): Promise<Map<string, PickupOutcome>> {
  try {
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) throw new Error(`pickup outcomes ${res.status}`);
    const { outcomes } = (await res.json()) as { outcomes: PickupOutcome[] };
    return new Map(outcomes.map(o => [o.orderId, o]));
  } catch (cause) {
    throw new Error("Pickup outcomes unavailable", { cause });
  }
}

/** How the pickups on a history page ended; nothing is asked when there are none. */
export function usePickupOutcomes(orderIds: string[]): Map<string, PickupOutcome> {
  const key = orderIds.length ? `/api/pickups?orders=${[...orderIds].sort().join(",")}` : null;
  const { data } = useSWR(key, readOutcomes);
  return data ?? new Map();
}

/** The i18n key that says how a pickup ended, or null while it is still open. */
export function outcomeKey(outcome: PickupOutcome | undefined): string | null {
  if (!outcome) return null;
  if (outcome.status === "picked_up") return "orders.pickupHandedOver";
  if (outcome.status === "cancelled") return "orders.pickupCancelled";
  if (outcome.status !== "no_show") return null;
  if (outcome.decision === "keep") return "orders.pickupNoShowKeep";
  return outcome.refundPending ? "orders.pickupNoShowRefundPending" : "orders.pickupNoShowRefund";
}
