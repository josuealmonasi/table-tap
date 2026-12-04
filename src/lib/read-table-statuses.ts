import type { SupabaseClient } from "@supabase/supabase-js";
import { everyRow } from "@/lib/paged";
import { tableStatuses } from "@/lib/table-status";

/** The same balances for the initial QR page and subsequent staff refreshes. */
export async function readTableStatuses(db: SupabaseClient, restaurantId: string) {
  const orders = await everyRow((from, to) => db
    .from("orders")
    .select("table_id, total, currency, paid, written_off, status")
    .eq("restaurant_id", restaurantId)
    .eq("paid", false)
    .is("account_id", null)
    .eq("written_off", false)
    .not("table_id", "is", null)
    .order("id").range(from, to), "what the tables owe");
  return Object.fromEntries(tableStatuses(orders));
}
