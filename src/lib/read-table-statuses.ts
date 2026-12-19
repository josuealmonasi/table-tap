import type { SupabaseClient } from "@supabase/supabase-js";
import { everyRow } from "@/lib/paged";
import { tableStatuses } from "@/lib/table-status";
import { paymentCoverage } from "@/lib/payment-coverage";

/** Read every open table balance for the QR page. */
export async function readTableStatuses(db: SupabaseClient, restaurantId: string) {
  const orders = await everyRow((from, to) => db
    .from("orders")
    .select("id, table_id, total, currency, paid, written_off, status")
    .eq("restaurant_id", restaurantId)
    .eq("paid", false)
    .is("account_id", null)
    .eq("written_off", false)
    .neq("status", "pending_payment")
    .not("table_id", "is", null)
    .order("id").range(from, to), "what the tables owe");
  // What was already collected comes off, as on Bills: a MX$40 part payment of
  // a MX$100 table left it showing MX$100 (sweep-live 5).
  const coverage = await paymentCoverage(restaurantId, orders, true);
  return Object.fromEntries(tableStatuses(orders.map(o => ({ ...o, collected: coverage.get(o.id) ?? 0 }))));
}
