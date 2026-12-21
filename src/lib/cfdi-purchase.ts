import type { CfdiTicket } from "@/lib/cfdi-ticket-token";
import { localDayKey } from "@/lib/day-window";
import { DEFAULT_TIME_ZONE } from "@/lib/open-menus";
import { orderCode } from "@/lib/order-code";
import { everyRow } from "@/lib/paged";
import { receiptCents } from "@/lib/receipt-amount";
import type { createAdminClient } from "@/lib/supabase/admin";

type Database = ReturnType<typeof createAdminClient>;
interface PaymentTime { order_id: string; created_at: string }
interface AllocationTime { order_id: string; payment: { created_at: string } }

function latestByOrder(rows: PaymentTime[]): Map<string, number> {
  const latest = new Map<string, number>();
  for (const row of rows) {
    latest.set(row.order_id, Math.max(latest.get(row.order_id) ?? -Infinity, Date.parse(row.created_at)));
  }
  return latest;
}

export async function readCfdiPurchase(db: Database, ticket: CfdiTicket, now = new Date()) {
  const { restaurantId, orderIds } = ticket;
  const [restaurant, purchases] = await Promise.all([
    db.from("restaurants").select("name, timezone").eq("id", restaurantId).maybeSingle(),
    db.from("orders").select("id, paid, written_off, status, total, currency, offline_at, created_at")
      .eq("restaurant_id", restaurantId).in("id", orderIds),
  ]);
  if (restaurant.error || purchases.error || !purchases.data) throw new Error("Could not read the CFDI purchase");
  const orders = purchases.data;
  if (!restaurant.data || orders.length !== orderIds.length) return { status: "not_found" } as const;
  if (orders.some(o => !o.paid || o.written_off || !(Number(o.total) > 0) || o.status === "cancelled" || o.status === "pending_payment")) {
    return { status: "not_settled" } as const;
  }

  const zone = restaurant.data.timezone ?? DEFAULT_TIME_ZONE;
  // The cutoff is cfdi_submit_v1's own month: null means it is taken for review, never closed.
  const [allocations, payments, month] = await Promise.all([
    everyRow<AllocationTime>((from, to) => db.from("payment_allocations")
      .select("order_id, payment:payments!payment_allocations_restaurant_id_payment_id_fkey(created_at)")
      .eq("restaurant_id", restaurantId).in("order_id", orderIds).order("id").range(from, to)
      .returns<AllocationTime[]>(), "CFDI allocation dates"),
    everyRow<PaymentTime>((from, to) => db.from("payments").select("order_id, created_at")
      .eq("restaurant_id", restaurantId).in("order_id", orderIds).order("id").range(from, to), "CFDI payment dates"),
    db.rpc("cfdi_sale_month_v1", { p_restaurant: restaurantId, p_orders: orderIds, p_zone: zone }),
  ]);
  if (month.error) throw new Error("Could not read the CFDI sale month");
  const allocated = latestByOrder(allocations.map(a => ({ order_id: a.order_id, created_at: a.payment.created_at })));
  const direct = latestByOrder(payments);
  const settledAt = Math.min(...orders.map(o =>
    allocated.get(o.id) ?? direct.get(o.id) ?? Date.parse(o.offline_at ?? o.created_at)));
  const currency = orders[0].currency;
  const cents = orders.reduce((sum, order) => sum + receiptCents(order.total), 0);
  if (!Number.isFinite(settledAt) || !Number.isSafeInteger(cents) || orders.some(o => o.currency !== currency)) {
    throw new Error("Inconsistent CFDI purchase");
  }

  const purchaseDate = localDayKey(new Date(settledAt), zone);
  const intakeOpen = month.data === null || localDayKey(now, zone).slice(0, 7) <= String(month.data).slice(0, 7);
  return { status: "resolved", purchase: {
    restaurantName: restaurant.data.name, folio: orderCode(orderIds[0]),
    purchaseDate, total: cents / 100, currency, intakeOpen,
  } } as const;
}
