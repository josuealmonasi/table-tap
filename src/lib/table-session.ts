import { billOrderSessionIds, readBillFlagOrders, type BillOrderSession } from "@/lib/bill-flag-orders";
import { createAdminClient } from "@/lib/supabase/admin";
import { endSplitsFor } from "@/lib/split-service";
import { OPEN_BILL_HOURS } from "@/lib/table-bill";

/**
 * A sitting: one party at one table, from their first order until the table is
 * clear again.
 *
 * This is what a bill belongs to. Asking "what has this table ordered lately"
 * was always a guess — it showed the floor a debt the diner could not pay, and
 * it could not tell one party from the next. A session answers exactly: the
 * bill is the orders in the sitting that is open right now, and a party that
 * has settled leaves nothing behind for the next one to be shown.
 */

/**
 * Opens the table's sitting, or joins the one already open.
 *
 * @param openedBy a member of staff, when it is staff opening the bill. It is
 * recorded only if this call CREATES the sitting: a waiter bringing a round to
 * a table that opened its own bill has not taken it over, and the diners keep
 * the card field they have been using all evening.
 */
export async function openSession(
  restaurantId: string,
  tableId: string,
  openedBy?: string | null,
): Promise<string | null> {
  const { data, error } = await createAdminClient().rpc("open_table_session_v2", {
    p_restaurant: restaurantId,
    p_table: tableId,
    p_max_hours: OPEN_BILL_HOURS,
    p_opened_by: openedBy ?? null,
  });
  if (error) return null;
  return (data as string) ?? null;
}

/**
 * Is this table's bill being settled by a member of staff in person?
 *
 * The one question every route that charges a card has to ask about a table
 * before charging it. A waiter who seated the party and took their order is
 * standing there with the machine and a running balance; a diner paying online
 * at the same moment pays for food the waiter is about to collect for.
 *
 * Asked of the sittings the table's UNPAID orders belong to — which is exactly
 * the set those routes would charge for. Asking only about the sitting that is
 * open right now was too narrow: a waiter's bill whose sitting had closed with
 * something still owed on it became payable online again, and the debt that is
 * most obviously the waiter's to collect is the one nobody is sitting at.
 *
 * Answered from the sitting rather than from the screen, because the screen is
 * not a guard: it hides a button, and a request can be made without one.
 */
export async function staffOpenedBill(
  restaurantId: string,
  tableId: string,
  sessionId?: string,
): Promise<boolean> {
  const orders = await readBillFlagOrders(restaurantId, tableId, sessionId);
  return staffOpenedBillForOrders(restaurantId, orders);
}

export function staffOpenedBillFromRows(
  orders: readonly BillOrderSession[],
  staffSession: { id: string } | undefined,
): boolean {
  return staffSession !== undefined && orders.some(order => order.session_id === staffSession.id);
}

export async function staffOpenedBillForOrders(
  restaurantId: string,
  orders: readonly BillOrderSession[],
): Promise<boolean> {
  const sessions = billOrderSessionIds(orders);
  if (sessions.length === 0) return false;

  const { data, error } = await createAdminClient()
    .from("table_sessions")
    .select("id")
    .eq("restaurant_id", restaurantId)
    .in("id", sessions)
    .not("opened_by", "is", null)
    .limit(1);
  if (error) throw new Error(`Could not read the table's sittings: ${error.message}`);
  return staffOpenedBillFromRows(orders, data?.[0]);
}

/**
 * Closes the sitting if nothing on it is owed any more.
 *
 * Called after every way money stops being outstanding, rather than at one
 * chokepoint, because there is no single one: a card, cash at the table, and a
 * debt written off are three different routes to the same empty table.
 */
export async function closeSessionIfClear(
  sessionId: string | null | undefined,
  reason: "paid" | "settled" | "written_off",
): Promise<void> {
  if (!sessionId) return;
  const db = createAdminClient();
  await db.rpc("close_session_if_clear_v3", { p_session: sessionId, p_reason: reason });

  // If that closed it, nothing is owed on this sitting any more — so a
  // division of it is over too, however it was going. Left locked, the shares
  // stay chargeable: `/api/split/pay` bills the amount frozen at the lock and
  // has no idea the waiter has already taken the cash.
  const { data: after } = await db
    .from("table_sessions").select("closed_at").eq("id", sessionId).maybeSingle();
  if (after?.closed_at) await endSplitsFor(sessionId);
}

/** Closes whatever sittings the given orders belonged to, if they are clear. */
export async function closeSessionsFor(
  orders: { session_id?: string | null }[],
  reason: "paid" | "settled" | "written_off",
): Promise<void> {
  const ids = [...new Set(orders.map(o => o.session_id).filter(Boolean))] as string[];
  await Promise.all(ids.map(id => closeSessionIfClear(id, reason)));
}
