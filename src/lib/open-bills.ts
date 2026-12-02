import { orderCode, type Order, type OrderLineItem } from "@/lib/types";
import { unpaidOrders } from "@/lib/table-bill";
import { receiptCents } from "@/lib/receipt-amount";
import { owedCents } from "@/lib/write-off-cents";
import { round2 } from "@/lib/money";

/**
 * A bill the floor can still act on: a table that hasn't settled, or a to-go
 * order that hasn't been paid for.
 *
 * Grouped by table and saved currency — one row per debt, because a
 * table is what a manager is asked about ("the four by the window want their
 * discount"), and one row per to-go order, because those have nobody sitting
 * anywhere. Oldest first: the longest wait is the one being asked about.
 */
export interface OpenBill {
  currency?: string;
  key: string;
  tableId: string | null;
  tableLabel: string | null;
  /** Short code shown for a to-go order, so it can be searched for. */
  code: string | null;
  /**
   * The ticket code of every order on the bill. A table's row shows its label,
   * not a code, but each of its orders printed one: a waiter holding ORD-1960
   * from a table's kitchen ticket must still find that table here.
   */
  codes: string[];
  /** What a walk-in gave at the counter, when they gave one. */
  customerName: string | null;
  orderIds: string[];
  items: OrderLineItem[];
  total: number;
  /** The loss SQL will record, rounded per order before its retained coverage. */
  writeOffCents?: number;
  /** What promotions took off this bill; `total` already has it deducted. */
  discount: number;
  /** A promotion is already on it; a second would discount the same food twice. */
  discounted: boolean;
  since: string;
  /** A table part-way through dividing its bill, and how far it has got. */
  split?: { shares: number; paidShares: number } | null;
  /**
   * Money already handed over against the SITTING rather than any one order.
   *
   * A share of a divided bill, or a waiter collecting part of it at the table
   * — the same thing as far as this row is concerned, and the same danger:
   * every order still reads as unpaid until the bill closes, so without this
   * the floor sees the full amount owing on a table that has already paid half
   * of it, and settling it in cash would take that half twice.
   */
  collected?: number;
}

/**
 * Which sittings a bill belongs to, if its orders are on any.
 *
 * Kept separate from `openBills` so the grouping stays a pure function of the
 * orders, and these are the only places that know about sittings.
 */
function sessionsOfBill(bill: OpenBill, sessionOf: Map<string, string>): Set<string | undefined> {
  return new Set(bill.orderIds.map(id => sessionOf.get(id)).filter(Boolean));
}

/** How far a table has got through dividing its bill. */
export function withSplits(
  bills: OpenBill[],
  splits: { session_id: string; shares: number; paidShares: number; currency?: string | null }[],
  sessionOf: Map<string, string>,
): OpenBill[] {
  return bills.map(bill => {
    const sessions = sessionsOfBill(bill, sessionOf);
    const found = splits.filter(s => sessions.has(s.session_id) && (!s.currency || !bill.currency || s.currency === bill.currency));
    return found.length ? { ...bill, split: {
      shares: found.reduce((sum, s) => sum + s.shares, 0),
      paidShares: found.reduce((sum, s) => sum + s.paidShares, 0),
    } } : bill;
  });
}

export function openBills(
  orders: Order[],
  paid = new Map(orders.map(o => [o.id, Number(o.collected ?? 0)])),
): OpenBill[] {
  const bills = new Map<string, OpenBill>();

  for (const order of unpaidOrders(orders)) {
    // Each currency is its own debt; a to-go order is its own bill.
    const identity = order.table_id ?? `order:${order.id}`;
    const key = order.currency ? `${identity}:${order.currency}` : identity;
    const found = bills.get(key);
    if (found) {
      found.orderIds.push(order.id);
      found.codes.push(orderCode(order.id));
      found.items.push(...(order.items ?? []));
      found.total = (receiptCents(found.total) + receiptCents(order.total)) / 100;
      found.writeOffCents = (found.writeOffCents ?? 0) + owedCents([order], paid);
      found.discount = round2(found.discount + Number(order.discount ?? 0));
      found.discounted = found.discounted || Boolean(order.coupon_code);
      if (order.created_at < found.since) found.since = order.created_at;
      continue;
    }
    bills.set(key, {
      key,
      currency: order.currency,
      tableId: order.table_id,
      tableLabel: order.table_label,
      code: order.table_id ? null : orderCode(order.id),
      codes: [orderCode(order.id)],
      customerName: order.customer_name ?? null,
      orderIds: [order.id],
      items: [...(order.items ?? [])],
      total: receiptCents(order.total) / 100,
      writeOffCents: owedCents([order], paid),
      discount: round2(Number(order.discount ?? 0)),
      discounted: Boolean(order.coupon_code),
      since: order.created_at,
    });
  }

  return [...bills.values()].sort((a, b) => a.since.localeCompare(b.since));
}

/** A code as typed or printed, without the dash or spaces: the printed code and the typed one, with or without its dash, are one code. */
const bareCode = (text: string) => text.toLowerCase().replace(/[\s-]/g, "");

/** Matches a bill by table label or order code, however the staff type it. */
export function matchesBill(bill: OpenBill, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const code = bareCode(q);
  return (
    (bill.tableLabel ?? "").toLowerCase().includes(q) ||
    // Every order's code, not only a to-go order's: a table's orders are
    // unpaid too, and their tickets carry codes (owner report 2026-12-01).
    (code.length > 0 && bill.codes.some(c => bareCode(c).includes(code))) ||
    // A cashier looking for a walk-in searches the name they were given, not
    // the code the diner's phone shows.
    (bill.customerName ?? "").toLowerCase().includes(q) ||
    bill.items.some(i => i.name.toLowerCase().includes(q))
  );
}

/**
 * The bills holding any of the orders a payment code resolved to.
 *
 * A split share or a part payment prints `PAY-…`, the payment's own code. It
 * names money, not an order, so the server turns it into the orders it paid
 * for (`/api/orders/by-payment`) and the list is filtered by those.
 */
export function billsWithOrders(bills: OpenBill[], orderIds: readonly string[]): OpenBill[] {
  const wanted = new Set(orderIds);
  return bills.filter(b => b.orderIds.some(id => wanted.has(id)));
}

/** Orders stay unpaid until the last part: the ledger has already covered some of their total. */
export function remainingBill(bill: Pick<OpenBill, "total" | "collected" | "writeOffCents">): number {
  return Math.max(0, bill.writeOffCents ?? (receiptCents(bill.total) - receiptCents(bill.collected ?? 0))) / 100;
}
