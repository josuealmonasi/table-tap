import { createAdminClient } from "@/lib/supabase/admin";

export interface BillOrderSession {
  session_id: string | null;
}

interface BillFlagOrder extends BillOrderSession {
  diner: string | null;
}

export async function readBillFlagOrders(
  restaurantId: string,
  tableId: string,
  sessionId?: string,
): Promise<BillFlagOrder[]> {
  let query = createAdminClient()
    .from("orders")
    .select("session_id, diner")
    .eq("restaurant_id", restaurantId)
    .eq("table_id", tableId)
    .eq("paid", false)
    .is("account_id", null)
    .eq("written_off", false)
    .neq("status", "pending_payment")
    .neq("status", "cancelled");
  if (sessionId) query = query.eq("session_id", sessionId);
  const { data, error } = await query;
  // Missing evidence must stop the bill and its payment guards.
  if (error) throw new Error(`Could not read the table's orders: ${error.message}`);
  return data ?? [];
}

export function billOrderSessionIds(orders: readonly BillOrderSession[]): string[] {
  return [...new Set(orders.map(order => order.session_id).filter((id): id is string => Boolean(id)))];
}
