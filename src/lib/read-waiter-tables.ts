import { createAdminClient } from "@/lib/supabase/admin";
import { unwrap } from "@/lib/unwrap";

interface WaiterTable {
  id: string;
  label: string;
}

/** The waiter needs the table picker, without the QR credentials. */
export async function readWaiterTables(restaurantId: string): Promise<WaiterTable[]> {
  const db = createAdminClient();
  return unwrap(await db.from("restaurant_tables").select("id, label")
    .eq("restaurant_id", restaurantId).order("label"), "the tables") ?? [];
}
