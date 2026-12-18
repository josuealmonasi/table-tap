import { createAdminClient } from "@/lib/supabase/admin";
import { readReturnAdjustments, returnComponents, verifyReturnedOrder } from "@/lib/return-components";
import { readReceiptReturns } from "@/lib/receipt-return-source";
import { receiptCents as cents } from "@/lib/receipt-amount";
import type { Order } from "@/lib/types";
import { DEFAULT_TIME_ZONE } from "@/lib/open-menus";

/**
 * The subset of an order the customer's tracker needs. Deliberately excludes
 * payment references (stripe_*), the internal note, and anything else the
 * customer-facing screen doesn't render.
 */
export type TrackedOrder = Pick<
  Order,
  | "id"
  | "restaurant_id"
  | "table_id"
  | "table_label"
  | "status"
  | "items"
  | "total"
  | "currency"
  // So a bill paid at the end is not called "Total paid".
  | "paid"
  // A counter name helps check what the cashier will call out, but this link
  // is shareable: the public projection must never carry that private name.
  // The floor cancelled this table's debt. For the diner that is the end of
  // it, whatever stage the kitchen last left it at — and the phone has to be
  // told, or it goes on offering to follow an order nobody is cooking.
  | "written_off"
> & {
  fulfilment?: "standard" | "pickup";
  pickup?: { status: PickupTrackerStatus; handoff_ref: string; promised_at: string; time_zone: string } | null;
  returnSummary?: TrackedReturnSummary;
};

export interface TrackedReturnSummary { paid: number; returned: number; pending: number }

export type PickupTrackerStatus = "awaiting_payment" | "confirmed" | "preparing" | "ready" | "picked_up" | "cancelled" | "refunded";

interface PickupProgressRow {
  status: string;
  handoff_ref: string;
  promised_at: string;
  time_zone: string;
  no_show_decision?: "refund" | "keep" | null;
}

/** Reduce the private progress record to the status the customer can see. */
export function pickupTrackerProjection(
  orderStatus: Order["status"],
  progress: PickupProgressRow,
): NonNullable<TrackedOrder["pickup"]> {
  let status: PickupTrackerStatus;
  if (progress.status === "no_show") status = progress.no_show_decision === "refund" ? "refunded" : "cancelled";
  else if (progress.status === "cancelled") status = "cancelled";
  else if (progress.status === "picked_up") status = "picked_up";
  else if (progress.status === "ready" || orderStatus === "ready") status = "ready";
  else if (orderStatus === "preparing") status = "preparing";
  else if (progress.status === "awaiting_payment") status = "awaiting_payment";
  else status = "confirmed";
  return { status, handoff_ref: progress.handoff_ref, promised_at: progress.promised_at, time_zone: progress.time_zone };
}

const TRACKER_COLUMNS =
  "id, restaurant_id, table_id, table_label, status, items, total, tip, service_fee, currency, paid, written_off, fulfilment";

// UUIDs only — avoids sending malformed ids to Postgres' uuid column.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Fetches a single order by its (unguessable) id using the SECRET key —
 * server-side only. The customer proves ownership by knowing the id; the
 * publishable key has no read access to orders at all. There's no way to
 * enumerate: a specific id is required and only that one row is returned.
 */
export async function fetchTrackedOrder(orderId: string): Promise<TrackedOrder | null> {
  if (!UUID_RE.test(orderId)) return null;
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("orders")
    .select(TRACKER_COLUMNS)
    .eq("id", orderId)
    .maybeSingle();
  // A read that failed is not an order that does not exist. It came back as
  // null, and the tracker page answered a diner who had just ordered with
  // "not found". Thrown: the page offers a retry and says nothing was lost.
  if (error) throw new Error(`Could not read the order: ${error.message}`);
  if (!data) return null;
  let pickup: TrackedOrder["pickup"] = null;
  if (data.fulfilment === "pickup") {
    const { data: progress, error: pickupError } = await admin.from("order_pickups")
      .select("status, handoff_ref, promised_at, no_show_decision").eq("order_id", orderId).maybeSingle();
    if (pickupError) throw new Error(`Could not read pickup progress: ${pickupError.message}`);
    if (!progress) throw new Error("Pickup order is missing progress");
    const { data: restaurant, error: restaurantError } = await admin.from("restaurants")
      .select("timezone").eq("id", data.restaurant_id).maybeSingle();
    if (restaurantError) throw new Error(`Could not read restaurant time zone: ${restaurantError.message}`);
    pickup = pickupTrackerProjection(data.status, { ...progress, time_zone: restaurant?.timezone ?? DEFAULT_TIME_ZONE });
  }
  const { tip, service_fee, ...order } = data as TrackedOrder & { tip: number; service_fee: number };
  const adjustments = await readReturnAdjustments(admin, order.restaurant_id, [order.id]);
  if (!adjustments.length) return { ...order, ...(pickup ? { pickup } : {}) };
  if (adjustments.some(a => a.currency !== order.currency)) throw new Error("The return currency differs from its sale");
  verifyReturnedOrder({ ...order, tip, service_fee }, adjustments);
  const components = returnComponents(adjustments);
  // Use the receipt's verified partial coverage. The retained bill is not
  // what the diner originally paid, nor proof the whole promise was returned.
  const [receipt] = await readReceiptReturns(admin, order.restaurant_id, [{ ...order,
    total: (cents(order.total) + cents(components.total)) / 100,
    tip: (cents(tip) + cents(components.tip)) / 100,
    service_fee: (cents(service_fee) + cents(components.service_fee)) / 100,
  }], adjustments);
  const returned = (receipt.returns ?? []).reduce((sum, r) => sum + (r.returned_cents ?? (r.status === "succeeded" ? cents(r.amount) : 0)), 0);
  return { ...order, ...(pickup ? { pickup } : {}), returnSummary: { paid: (cents(order.total) + cents(components.total)) / 100,
    returned: returned / 100, pending: (cents(components.total) - returned) / 100 } };
}
