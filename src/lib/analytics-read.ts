import type { AnalyticsOrder } from "@/lib/analytics";
import type { CortePayment } from "@/lib/corte";
import { everyRow } from "@/lib/paged";
import type { createAdminClient } from "@/lib/supabase/admin";

type Db = ReturnType<typeof createAdminClient>;

export interface PaidAnalyticsOrder extends AnalyticsOrder {
  id: string;
  currency: string;
  table_id: string | null;
  table_label: string | null;
}

/** The reader shared by Analytics and digest discovery uses a tab's collection day. */
export function readAnalyticsOrders(db: Db, restaurantId: string, currency: string, from: string, to: string) {
  return everyRow<PaidAnalyticsOrder>((a, b) => db.rpc("analytics_sales_v1", {
    p_restaurant: restaurantId, p_currency: currency, p_from: from, p_to: to,
  }).order("id").range(a, b), "the period's sales");
}

/** Takings follow the payment ledger's clock, including online card payments. */
export function readCortePayments(db: Db, restaurantId: string, currency: string, from: string, to?: string) {
  return everyRow<CortePayment>((a, b) => {
    const query = db.from("payments").select("actor_email, amount, method")
      .eq("restaurant_id", restaurantId).eq("currency", currency).gte("created_at", from)
      .order("id").range(a, b);
    return to ? query.lt("created_at", to) : query;
  }, "the period's takings");
}
