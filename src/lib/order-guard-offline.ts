import type { NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { frozenBlocks, planBlocks } from "@/lib/plan-guard";
import { currentOfflinePrice, sameOfflinePrice } from "@/lib/offline-pricing";
import type { OfflineCharge } from "@/lib/offline-sale";
import type { PosSaleBody } from "@/lib/pos-sale";
import type { createAdminClient } from "@/lib/supabase/admin";
import type { OrderLineItem } from "@/lib/types";

type Db = ReturnType<typeof createAdminClient>;

export interface OfflineIntake { blocked: NextResponse | null; suspended: boolean }

/**
 * The guard's intake step (order-guard.ts): what decides whether an offline
 * receipt may be rung at once or waits for a manager. Receiving collected
 * money is separate from allowing a new sale, so neither answer refuses it.
 */
export async function offlineIntake(db: Db, restaurantId: string): Promise<OfflineIntake> {
  const blocked = await frozenBlocks(restaurantId) ?? await planBlocks(restaurantId, "pos");
  // A suspended restaurant rings no sale straight from the device: it waits in
  // the review queue for a manager, like any sale the server cannot settle
  // (security sweep 2026-11-24). Unreadable means suspended: nothing is rung.
  const { data: state, error: stateError } = await db.from("restaurants").select("suspended_at").eq("id", restaurantId).maybeSingle();
  const suspended = Boolean(stateError || !state || state.suspended_at);
  return { blocked, suspended };
}

/** The menu's pricing revision (offline_pricing_revision_v1); undefined when unreadable. */
async function pricingRevision(db: Db, restaurantId: string): Promise<string | undefined> {
  const { data, error } = await db.rpc("offline_pricing_revision_v1", { p_restaurant: restaurantId });
  return error || typeof data !== "string" ? undefined : data;
}

export interface OfflinePriceInput {
  body: PosSaleBody;
  restaurant: { service_pct: number; service_enabled: boolean };
  charge: OfflineCharge;
  savedLines: OrderLineItem[];
}
export interface OfflinePrices {
  /** Null on recover: the manager's approval stands for the price. */
  revision: string | null;
  current: Awaited<ReturnType<typeof currentOfflinePrice>> | undefined;
}

/**
 * The guard's prices step. Today's menu, with sold-out and closed waived,
 * prices the receipt; a different price sends it to a manager. On recover
 * the manager accepts the collected price, and the reprice only measures the drift.
 */
export async function offlinePrices(
  db: Db, restaurantId: string, { body, restaurant, charge, savedLines }: OfflinePriceInput, approved: boolean,
): Promise<{ refused: NextResponse } | (OfflinePrices & { refused?: undefined })> {
  // The menu's pricing as of before the comparison below. The writer checks it
  // again under the money lock: a price changed in between sends the receipt
  // to a manager instead of posting it with zero drift (bl39 finding 3).
  const revision = approved ? null : await pricingRevision(db, restaurantId);
  if (revision === undefined) return { refused: await apiError("apiErr.verifyOrders", 503, undefined, { held: true }) };
  const current = await currentOfflinePrice(db, restaurantId, body, restaurant).catch(() => undefined);
  if (current === undefined && !approved) return { refused: await apiError("apiErr.verifyOrders", 503, undefined, { held: true }) };
  if (!approved && !sameOfflinePrice(charge, savedLines, current ?? null)) {
    return { refused: await apiError("apiErr.offlineApproval", 409, undefined, { held: true, reviewReason: "apiErr.offlineApproval" }) };
  }
  return { revision, current };
}
