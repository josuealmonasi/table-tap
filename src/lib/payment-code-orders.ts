import type { createAdminClient } from "@/lib/supabase/admin";

type Admin = ReturnType<typeof createAdminClient>;

/** More payments than a search box can mean: a 4-character code is ambiguous past this. */
const MAX_PAYMENTS = 20;
/** Orders shown for one code: a sitting with this many orders is already a whole page. */
const MAX_ORDERS = 200;

interface PaymentRow {
  id: string;
  order_id: string | null;
  session_id: string | null;
}

/**
 * The orders a `PAY-` code paid for, at one restaurant.
 *
 * A payment reaches its orders three ways, and each has to be followed:
 * `order_id` when it settled one order, `payment_allocations` when it was
 * spread across several, and `session_id` when it was a share of a sitting —
 * a split share or a part payment, which is exactly the receipt that prints
 * a payment code. Every read is scoped by `restaurantId`: this runs with the
 * secret key, so that filter is the tenant boundary.
 */
export async function ordersForPaymentCode(
  db: Admin,
  restaurantId: string,
  range: { from: string; to: string },
): Promise<string[]> {
  const payments = await db.from("payments").select("id, order_id, session_id")
    .eq("restaurant_id", restaurantId).gte("id", range.from).lte("id", range.to)
    .order("id").limit(MAX_PAYMENTS);
  if (payments.error) throw new Error(payments.error.message);
  const rows = (payments.data ?? []) as PaymentRow[];
  if (!rows.length) return [];

  const found = new Set(rows.map(p => p.order_id).filter((id): id is string => Boolean(id)));

  const allocations = await db.from("payment_allocations").select("order_id")
    .eq("restaurant_id", restaurantId).in("payment_id", rows.map(p => p.id)).limit(MAX_ORDERS);
  if (allocations.error) throw new Error(allocations.error.message);
  for (const a of (allocations.data ?? []) as { order_id: string }[]) found.add(a.order_id);

  const sessions = [...new Set(rows.map(p => p.session_id).filter((id): id is string => Boolean(id)))];
  if (sessions.length) {
    const orders = await db.from("orders").select("id")
      .eq("restaurant_id", restaurantId).in("session_id", sessions).limit(MAX_ORDERS);
    if (orders.error) throw new Error(orders.error.message);
    for (const o of (orders.data ?? []) as { id: string }[]) found.add(o.id);
  }

  // Only ids still at THIS restaurant go back: a search result that opens
  // onto nothing is worse than no result.
  const ids = [...found].slice(0, MAX_ORDERS);
  if (!ids.length) return [];
  const live = await db.from("orders").select("id").eq("restaurant_id", restaurantId).in("id", ids);
  if (live.error) throw new Error(live.error.message);
  return ((live.data ?? []) as { id: string }[]).map(o => o.id);
}
