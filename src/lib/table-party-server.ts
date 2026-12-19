import { createAdminClient } from "@/lib/supabase/admin";
import { splitCeiling, type Ordered } from "@/lib/table-party";

/**
 * How many people are eating on this table's open bill.
 *
 * SERVER-ONLY: reads with the secret key, scoped by restaurant AND table. The
 * device tokens stay on the server. The client receives the count.
 *
 * The same sitting and orders the bill is built from, so the number of shares can
 * never exceed the number of people the bill is actually made of.
 */
export async function tableParty(restaurantId: string, tableId: string, sessionId: string): Promise<number> {
  const { data } = await createAdminClient()
    .from("orders")
    .select("diner")
    .eq("restaurant_id", restaurantId)
    .eq("table_id", tableId)
    .eq("session_id", sessionId)
    .eq("paid", false)
    .is("account_id", null)
    .eq("written_off", false)
    .neq("status", "pending_payment")
    .neq("status", "cancelled");
  return tablePartyFromRows(data ?? []);
}

export function tablePartyFromRows(orders: Ordered[]): number {
  return splitCeiling(orders);
}
