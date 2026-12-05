import type { SupabaseClient } from "@supabase/supabase-js";
import { everyRow } from "@/lib/paged";
import { tableStatuses } from "@/lib/table-status";

/** Read every open table balance for the QR page. */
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
