import type { createAdminClient } from "@/lib/supabase/admin";

type Admin = ReturnType<typeof createAdminClient>;

/** Bound the number of matching payments an abbreviated code can return. */
const MAX_PAYMENTS = 20;
/** Bound the total order results for one code. */
const MAX_ORDERS = 200;

interface PaymentRow {
  id: string;
  order_id: string | null;
  allocation_origin: string;
  stripe_payment_intent: string | null;
  stripe_account_id: string | null;
}

/**
 * The orders a `PAY-` code paid for, at one restaurant.
 *
 * The direct order and the ledger allocations establish coverage. A legacy
 * charge can also match a single order frozen on its paid checkout. Every read is
 * scoped by `restaurantId` because this runs with the secret key.
 */
export async function ordersForPaymentCode(
  db: Admin,
  restaurantId: string,
  range: { from: string; to: string },
): Promise<string[]> {
  const payments = await db.from("payments").select("id, order_id, allocation_origin, stripe_payment_intent, stripe_account_id")
    .eq("restaurant_id", restaurantId).gte("id", range.from).lte("id", range.to)
    .order("id").limit(MAX_PAYMENTS);
  if (payments.error) throw new Error(payments.error.message);
  const rows = (payments.data ?? []) as PaymentRow[];
  if (!rows.length) return [];

  const found = new Set(rows.map(p => p.order_id).filter((id): id is string => Boolean(id)));

  const allocations = await db.from("payment_allocations").select("payment_id, order_id")
    .eq("restaurant_id", restaurantId).in("payment_id", rows.map(p => p.id))
    .order("payment_id").order("order_id").limit(MAX_ORDERS);
  if (allocations.error) throw new Error(allocations.error.message);
  const allocated = new Set<string>();
  for (const allocation of allocations.data ?? []) {
    found.add(allocation.order_id);
    allocated.add(allocation.payment_id);
  }

  // A frozen multi-order scope lists what could be paid. Only a singleton
  // identifies the order a legacy charge covered without an allocation.
  const legacy = new Map<string, string>();
  for (const payment of rows) {
    if (payment.allocation_origin === "legacy" && !payment.order_id && !allocated.has(payment.id)
      && payment.stripe_payment_intent && payment.stripe_account_id) {
      legacy.set(payment.stripe_payment_intent, payment.stripe_account_id);
    }
  }
  if (legacy.size && found.size < MAX_ORDERS) {
    const checkouts = await db.from("diner_checkouts").select("stripe_payment_intent, stripe_account_id, order_ids")
      .eq("restaurant_id", restaurantId).eq("status", "paid").in("stripe_payment_intent", [...legacy.keys()]);
    if (checkouts.error) throw new Error(checkouts.error.message);
    for (const checkout of checkouts.data ?? []) {
      if (legacy.get(checkout.stripe_payment_intent) === checkout.stripe_account_id && checkout.order_ids.length === 1) {
        found.add(checkout.order_ids[0]);
      }
    }
  }

  // Only ids still at THIS restaurant go back: a search result that opens
  // onto nothing is worse than no result.
  const ids = [...found].slice(0, MAX_ORDERS);
  if (!ids.length) return [];
  const live = await db.from("orders").select("id").eq("restaurant_id", restaurantId).in("id", ids);
  if (live.error) throw new Error(live.error.message);
  return ((live.data ?? []) as { id: string }[]).map(o => o.id);
}
