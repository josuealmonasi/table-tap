import { paymentCoverageDetails } from "@/lib/payment-coverage";
import { everyRow } from "@/lib/paged";
import { ownPaidOrderIds } from "@/lib/receipt-payment-owners";
import { createAdminClient } from "@/lib/supabase/admin";
import type { TableMember } from "@/lib/table-membership";
import { billWindowStart, paidOrders, unpaidOrders } from "@/lib/table-bill";
import { outstandingFromOrders, type Outstanding } from "@/lib/table-outstanding";
import type { Order } from "@/lib/types";

/**
 * What a table still owes, read server-side.
 *
 * Customers cannot read `orders` at all — the policy that let them was removed
 * as over-permissive — so this goes through the secret key and hands back only
 * the fields a diner needs to recognise their food and settle for it. Same
 * shape as the order tracker, for the same reason.
 *
 * For a diner this is the sitting they are part of, so the party sitting down
 * now is never shown — or asked to pay — what the last party left behind.
 * Staff see the lot.
 *
 * The printed URL only opens the menu. A diner needs the approved membership
 * the route verified from its server-issued cookie before any bill is read.
 */

/** Only the columns the bill screen and the waiter's modal actually show. */
const FIELDS =
  "id, table_label, status, items, subtotal, discount, service_fee, tip, total, currency, tax_pct, paid, written_off, coupon_code, customer_name, created_at, diner";

function billOrders<Fields extends string>(restaurantId: string, tableId: string, fields: Fields) {
  return createAdminClient().from("orders").select(fields)
    .eq("restaurant_id", restaurantId).eq("table_id", tableId)
    .eq("written_off", false).neq("status", "pending_payment")
    .order("created_at", { ascending: true });
}

function withCoverage(orders: Order[], coverage: Awaited<ReturnType<typeof paymentCoverageDetails>>): Order[] {
  return orders.map(o => ({ ...o, collected: coverage.get(o.id)?.amount ?? 0, collected_tip: coverage.get(o.id)?.tip ?? 0 }));
}

/** The staff screen and its settlement totals share the same unpaid orders. */
export async function fetchStaffTableBill(restaurantId: string, tableId: string): Promise<{ orders: Order[]; outstanding: Outstanding }> {
  const [rows, settled] = await Promise.all([
    everyRow((from, to) => billOrders(restaurantId, tableId, `${FIELDS}, session_id`)
      .eq("paid", false).is("account_id", null).order("id").range(from, to), "the open table orders"),
    billOrders(restaurantId, tableId, FIELDS).eq("paid", true).gte("created_at", billWindowStart().toISOString()),
  ]);
  if (settled.error) throw new Error(`Could not load the table's bill: ${settled.error.message}`);
  const unpaid = unpaidOrders(rows);
  const coverage = await paymentCoverageDetails(restaurantId, unpaid);
  const outstanding = outstandingFromOrders(unpaid, coverage);
  // The sitting is needed for settlement and splits, and is outside the bill's response fields.
  const display = unpaid.map(row => {
    const order: Omit<typeof row, "session_id"> & { session_id?: string | null } = { ...row };
    delete order.session_id;
    return order;
  });
  return { orders: [...withCoverage(display as Order[], coverage), ...paidOrders((settled.data ?? []) as Order[])], outstanding };
}

export async function fetchTableBill(
  restaurantId: string,
  tableId: string,
  /**
   * Who is asking. A diner is shown this service only, so the party sitting
   * down now is never asked to pay for the last one. Staff are shown
   * everything owed, because they are the ones who have to collect it or
   * write it off — hiding a debt from the till is how the floor ends up
   * looking at a bill that says MX$105 while the app says nothing is owed.
   */
  audience: "diner" | "staff" = "diner",
  /**
   * The sitting this phone is part of, if it has one. Its own bill stays
   * payable however long it has been open — the diner who ordered it is the
   * one person who should never be told the table owes nothing.
   */
  sessionId?: string | null,
  member?: TableMember | null,
): Promise<Order[]> {
  const base = () => billOrders(restaurantId, tableId, FIELDS);

  // An account's orders are owed by the account, not the table.
  let owed = base().eq("paid", false).is("account_id", null);
  // What was already paid is shown but ALWAYS scoped to this meal, and that is
  // the difference from what is owed: an old debt is the waiter's, to collect
  // or write off, which is why it carries no window. What was paid is not
  // collected — it is context for the bill now. Without the window, demo table
  // 6 opened collection with 25 rows from months back and an "already paid" of
  // MX$1,797, which says nothing about what is on the table tonight.
  let settled = base().eq("paid", true).gte("created_at", billWindowStart().toISOString());

  if (audience === "diner") {
    // Their own sitting only: falling back to the current one handed a saved
    // QR the next party's food. Even a caller naming a real sitting must have
    // the cookie that the route verified, for this restaurant and table.
    if (!member || !sessionId || member.sessionId !== sessionId ||
        member.restaurantId !== restaurantId || member.tableId !== tableId) return [];
    owed = owed.eq("session_id", sessionId);
    settled = settled.eq("session_id", sessionId);
    // Membership ends when the party leaves. The remaining exception is
    // paying one's own food, never reading somebody else's closed bill.
    if (member.legacyOrderIds) {
      owed = owed.in("id", member.legacyOrderIds);
      settled = settled.in("id", member.legacyOrderIds);
    } else if (member.closed) {
      owed = owed.eq("diner", member.id);
    }
  }

  const [owedRes, settledRes] = await Promise.all([owed, settled]);
  const error = owedRes.error ?? settledRes.error;
  if (error) throw new Error(`Could not load the table's bill: ${error.message}`);

  // `pending_payment` is already excluded above — those are carts mid-Stripe,
  // not debts. unpaidOrders drops cancelled ones; paidOrders drops those and
  // the written-off, so an order falls on one side or the other and never both.
  const outstanding = unpaidOrders((owedRes.data ?? []) as Order[]);
  const coverage = await paymentCoverageDetails(restaurantId, outstanding, audience === "staff");
  let paid = paidOrders((settledRes.data ?? []) as Order[]);
  if (audience === "diner" && member && !member.legacyOrderIds) {
    const otherIds = paid.filter(o => o.diner !== member.id).map(o => o.id);
    const paidByMember = await ownPaidOrderIds(createAdminClient(), restaurantId, member.sessionId, member.id, otherIds);
    paid = paid.filter(o => o.diner === member.id || paidByMember.has(o.id));
  }
  return [
    ...withCoverage(outstanding, coverage),
    ...paid,
  ];
}

/**
 * What a single counter order owes.
 *
 * The QR that isn't a table produces orders with nobody sitting anywhere, so
 * there is no sitting to group them by: the order *is* the bill. Scoped to the
 * restaurant asking, so an id from another business finds nothing — the same
 * boundary a table id gets, and the only thing standing between one tenant's
 * cashier and another tenant's money.
 */
export async function fetchCounterBill(
  restaurantId: string,
  orderId: string,
): Promise<Order[]> {
  const db = createAdminClient();
  const { data, error } = await db
    .from("orders")
    .select(FIELDS)
    .eq("restaurant_id", restaurantId)
    .eq("id", orderId)
    // No table: half a table's bill is not collected through here.
    .is("table_id", null)
    // Nor a pickup: it was paid online before it was made.
    .neq("fulfilment", "pickup")
    .neq("status", "pending_payment");

  if (error) throw new Error(`Could not load the counter bill: ${error.message}`);
  return unpaidOrders((data ?? []) as Order[]);
}
