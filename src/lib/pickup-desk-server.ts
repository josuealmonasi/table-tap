import { createAdminClient } from "@/lib/supabase/admin";
import { deskOrder, type DeskPickup, type PickupOutcome } from "@/lib/pickup-desk";
import type { OrderLineItem } from "@/lib/types";

interface PickupRow {
  order_id: string;
  handoff_ref: string;
  status: PickupOutcome["status"];
  promised_at: string;
  ready_at: string | null;
  no_show_decision: "refund" | "keep" | null;
  no_show_adjustment: string | null;
}

const dishesIn = (items: OrderLineItem[] | null): number =>
  (items ?? []).reduce((sum, item) => sum + Number(item.qty ?? 1), 0);

/**
 * The paid pickups still to hand over, read with the secret key because
 * `order_pickups` is server-only. Scoped to the caller's restaurant; no plan
 * check, so an accepted order is still handed over after a downgrade or a
 * subscription lock. Never the contact: the counter calls out a name.
 */
export async function deskPickups(restaurantId: string): Promise<DeskPickup[]> {
  const db = createAdminClient();
  const { data: rows, error } = await db.from("order_pickups")
    .select("order_id, handoff_ref, status, promised_at, ready_at")
    .eq("restaurant_id", restaurantId).in("status", ["confirmed", "ready"])
    .order("promised_at").limit(200);
  if (error) throw new Error(`pickup desk: ${error.message}`);
  const pickups = (rows ?? []) as Pick<PickupRow, "order_id" | "handoff_ref" | "status" | "promised_at" | "ready_at">[];
  if (pickups.length === 0) return [];
  const { data: orders, error: orderError } = await db.from("orders")
    .select("id, customer_name, items, paid")
    .eq("restaurant_id", restaurantId).in("id", pickups.map(p => p.order_id));
  if (orderError) throw new Error(`pickup desk orders: ${orderError.message}`);
  const byId = new Map((orders ?? []).map(o => [o.id as string, o]));
  // A ready email whose outcome nobody knows: the counter should say so.
  const { data: notices, error: noticeError } = await db.from("pickup_ready_jobs").select("order_id")
    .eq("restaurant_id", restaurantId).eq("status", "uncertain").in("order_id", pickups.map(p => p.order_id));
  if (noticeError) throw new Error(`pickup desk notices: ${noticeError.message}`);
  const uncertain = new Set((notices ?? []).map(n => n.order_id as string));
  return pickups.flatMap(p => {
    const order = byId.get(p.order_id);
    // Only paid pickups are counter work; a confirmed pickup always is.
    if (!order?.paid) return [];
    return [{
      orderId: p.order_id, ref: p.handoff_ref, name: (order.customer_name as string | null) ?? null,
      status: p.status as DeskPickup["status"], promisedAt: p.promised_at, readyAt: p.ready_at,
      dishes: dishesIn(order.items as OrderLineItem[] | null), noticeUncertain: uncertain.has(p.order_id),
    }];
  }).sort(deskOrder);
}

/** How these pickups ended (history), with whether a no-show refund still waits on Stripe. */
export async function pickupOutcomes(restaurantId: string, orderIds: string[]): Promise<PickupOutcome[]> {
  if (orderIds.length === 0) return [];
  const db = createAdminClient();
  const { data, error } = await db.from("order_pickups")
    .select("order_id, handoff_ref, status, promised_at, ready_at, no_show_decision, no_show_adjustment")
    .eq("restaurant_id", restaurantId).in("order_id", orderIds);
  if (error) throw new Error(`pickup outcomes: ${error.message}`);
  const rows = (data ?? []) as PickupRow[];
  const adjustments = rows.map(r => r.no_show_adjustment).filter((id): id is string => Boolean(id));
  const pending = new Set<string>();
  if (adjustments.length > 0) {
    const { data: ops, error: opsError } = await db.from("refund_operations").select("adjustment_id, status")
      .eq("restaurant_id", restaurantId).in("adjustment_id", adjustments);
    if (opsError) throw new Error(`pickup refunds: ${opsError.message}`);
    for (const op of ops ?? []) if (op.status !== "succeeded") pending.add(op.adjustment_id as string);
  }
  return rows.map(r => ({
    orderId: r.order_id, ref: r.handoff_ref, status: r.status, decision: r.no_show_decision,
    refundPending: r.no_show_adjustment !== null && pending.has(r.no_show_adjustment),
  }));
}
