import { logEvent } from "@/lib/activity-log";
import { logDetail } from "@/lib/log-detail";
import { createAdminClient } from "@/lib/supabase/admin";
import { closeSessionsFor } from "@/lib/table-session";
import type { SaldoSettlement } from "./spend";

/** One line per tender, so the log, the corte and the ledger add up the same money once each. */
export async function logSpend(actor: { restaurantId: string; email: string }, paid: SaldoSettlement,
  place: { table?: string | null; code?: string }): Promise<void> {
  const tenders = [
    { method: "saldo", cents: paid.saldo_cents, tip: 0 },
    ...(paid.rest_cents > 0 ? [{ method: paid.rest_method!, cents: paid.rest_cents, tip: paid.tip_cents }] : []),
  ];
  for (const tender of tenders) {
    await logEvent({ restaurantId: actor.restaurantId, actor: actor.email, entity: "bill", action: "paid",
      detail: logDetail({ ...place, orders: place.code ? undefined : paid.order_ids.length, amount: (tender.cents / 100).toFixed(2),
        tip: tender.tip > 0 ? (tender.tip / 100).toFixed(2) : undefined, currency: "MXN", method: tender.method }) });
  }
}

/**
 * What a settled bill leaves behind, as any other collection does it: the
 * sitting closes once nothing is owed on it, and so does the table's open
 * request to pay. Best effort: the sale is already in the books.
 */
export async function clearSettledBill(restaurantId: string, orderIds: string[]): Promise<{ tableLabel: string | null }> {
  const db = createAdminClient();
  const { data: orders, error } = await db.from("orders").select("session_id, table_id, table_label")
    .eq("restaurant_id", restaurantId).in("id", orderIds);
  if (error || !orders?.length) {
    console.error("saldo: a paid bill could not be cleared:", error?.message ?? "no orders");
    return { tableLabel: null };
  }
  await closeSessionsFor(orders, "settled");
  const tableId = orders[0].table_id as string | null;
  if (tableId) {
    const { data: owed, error: owedError } = await db.from("orders").select("id")
      .eq("restaurant_id", restaurantId).eq("table_id", tableId).eq("paid", false).is("account_id", null)
      .eq("written_off", false).neq("status", "pending_payment").neq("status", "cancelled").limit(1);
    if (!owedError && !owed?.length) {
      await db.from("service_requests").update({ status: "done" }).eq("restaurant_id", restaurantId)
        .eq("table_id", tableId).eq("kind", "pay").eq("status", "open");
    }
  }
  return { tableLabel: (orders[0].table_label as string | null) ?? null };
}
