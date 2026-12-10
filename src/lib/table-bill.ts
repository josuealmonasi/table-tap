import type { Order, OrderLineItem } from "@/lib/types";
import { round2 } from "@/lib/money";

/**
 * The most open orders one bill can name.
 *
 * A table of twelve ordering three rounds is nowhere near this. The number is
 * here because the routes that settle a bill put every id in a `.in(...)`
 * filter, which PostgREST sends as a URL — a thousand ids is a Bad Request and
 * five thousand a 414, and a lookup that never ran looks exactly like a bill
 * with nothing left on it.
 */
export const MAX_BILL_ORDERS = 200;

/**
 * What a dine-in table still owes.
 *
 * A bill is the unpaid orders on a table, whoever placed them — that is what a
 * bill is in a restaurant, and it is what the waiter settles. The app has no
 * diner accounts, so "mine" is decided by which order ids this phone has a
 * record of placing; everything else on the table is somebody else's.
 *
 * Pure, so the customer's bill screen, the waiter's modal and the tests all
 * agree on the arithmetic without any of them re-deriving it.
 */

/**
 * How far back a table's bill reaches.
 *
 * A bill has no natural end: an order nobody settled stays owed forever, so
 * the next party to sit down would find the last party's food on their bill —
 * and "pay everything" would charge them for it. Bounding it to the current
 * service is what makes a table safe for new diners without anyone having to
 * remember to clear it.
 *
 * Eight hours covers the longest sitting anyone has, and rolls rather than
 * resetting at midnight, so a table that orders at 23:50 still has its bill at
 * 00:20. Nothing older is lost: it stays on the manager's open bills, to be
 * settled or cancelled by a person rather than quietly forgotten.
 */
export const OPEN_BILL_HOURS = 8;

/** The oldest order a table's own bill still counts. */
export function billWindowStart(now: Date = new Date()): Date {
  return new Date(now.getTime() - OPEN_BILL_HOURS * 60 * 60 * 1000);
}

export interface BillSide {
  collected?: number;
  orders: Order[];
  /** Every line across those orders, for listing what is being paid for. */
  items: OrderLineItem[];
  total: number;
  /**
   * What promotions already took off — a code the floor applied, or one the
   * diner used when ordering. `total` is net of it.
   *
   * Carried because a bill whose lines add up to more than its total is a bill
   * nobody trusts: the diner needs to see where the difference went.
   */
  discount: number;
  /**
   * The service charge inside `total`, as each order was priced when it was
   * placed. Carried so the bill can say what it is: summed into the total
   * alone, a MX$4.00 salad read "Subtotal MX$4.40" with nothing to say why.
   */
  service: number;
  /** A tip already on these orders, inside `total` too. */
  tip: number;
}

export interface TableBill {
  /** Placed from this phone. */
  mine: BillSide;
  /** Placed from other phones at the same table. */
  others: BillSide;
  /**
   * Already paid at this table, and therefore outside the total.
   *
   * Shown, not charged. Where the table settles at the end, one diner can pay
   * for their dish by card while the rest leave the bill open: if what was paid
   * disappears, the waiter looks at the table and sees no trace that anyone has
   * paid, and the one who paid has nothing to show for it. It appears struck
   * through, with its mark, and does not add up.
   */
  paid: BillSide;
  /** Everything outstanding — what "pay the lot" settles. */
  total: number;
  /** Everything already taken off the table's bill. */
  discount: number;
  /** The service charge inside `total`. */
  service: number;
  /** A tip already inside `total`. */
  tip: number;
  /** Nothing owed: no bill, and no reason to show a bill button. */
  settled: boolean;
}

/**
 * The three fields that decide whether an order is still owed for.
 *
 * Generic over the row rather than fixed to a full `Order`, so a query that
 * selected only the columns it needs is filtered by the same rule as the bill
 * screen instead of copying the rule out — which is how the two come to
 * disagree about what a table owes.
 */
type OrderState = Pick<Order, "paid" | "written_off" | "status" | "account_id" | "fulfilment">;

/**
 * Orders still owed for.
 *
 * Cancelled ones were never served. Written-off ones were served and never
 * paid for, but the restaurant has already given up on them — showing either
 * on a bill would ask somebody to pay for food nobody is charging for.
 */
export function unpaidOrders<T extends OrderState>(orders: T[]): T[] {
  // An account's orders are owed by the account: never on the table's bill.
  // A pickup is paid online before it is made; it is never owed in person.
  return orders.filter(o => !o.paid && !o.written_off && !o.account_id && o.fulfilment !== "pickup" && o.status !== "cancelled");
}

/**
 * What has already been paid at this table.
 *
 * Not cancelled, because that was never served. Not written off either: that
 * was served and nobody charged for it, and putting it beside what was paid
 * would say money came in that did not.
 */
export function paidOrders<T extends OrderState>(orders: T[]): T[] {
  return orders.filter(o => o.paid && !o.written_off && o.status !== "cancelled");
}

function side(orders: Order[]): BillSide {
  const mixed = new Set(orders.map(o => o.currency)).size > 1;
  return {
    orders,
    items: orders.flatMap(o => o.items ?? []),
    // Rounded once at the end: summing pre-rounded totals is what makes a bill
    // disagree with the sum of its parts by a cent.
    total: mixed ? 0 : round2(orders.reduce((sum, o) => sum + Number(o.total) - Number(o.collected ?? 0), 0)),
    ...(orders.some(o => Number(o.collected) > 0) ? { collected: round2(orders.reduce((sum, o) => sum + Number(o.collected ?? 0), 0)) } : {}),
    discount: round2(orders.reduce((sum, o) => sum + Number(o.discount ?? 0), 0)),
    service: round2(orders.reduce((sum, o) => sum + Number(o.service_fee ?? 0), 0)),
    tip: round2(orders.reduce((sum, o) => sum + Number(o.tip ?? 0) - Number(o.collected_tip ?? 0), 0)),
  };
}

/**
 * @param orders   every order on the table (paid ones are filtered out here)
 * @param myOrderIds ids this phone placed, from its own local record
 */
export function tableBill(orders: Order[], myOrderIds: string[]): TableBill {
  const owed = unpaidOrders(orders);
  const mixed = new Set(owed.map(o => o.currency)).size > 1;
  const mineSet = new Set(myOrderIds);
  const mine = side(owed.filter(o => mineSet.has(o.id)));
  const others = side(owed.filter(o => !mineSet.has(o.id)));
  return {
    mine,
    others,
    paid: side(paidOrders(orders)),
    total: mixed ? 0 : round2(mine.total + others.total),
    discount: mixed ? 0 : round2(mine.discount + others.discount),
    service: mixed ? 0 : round2(mine.service + others.service),
    tip: mixed ? 0 : round2(mine.tip + others.tip),
    settled: owed.length === 0,
  };
}

/**
 * Which orders a chosen payment covers.
 *
 * "Mine" is only offered when somebody else is also on the bill — with nothing
 * else outstanding, paying "mine" and paying "everything" are the same act, and
 * offering both invites the diner to wonder what the difference is.
 */
export function ordersToPay(bill: TableBill, scope: "all" | "mine"): Order[] {
  return scope === "mine" ? bill.mine.orders : [...bill.mine.orders, ...bill.others.orders];
}

/** Is there anything for this phone to choose between? */
export function canPayMineOnly(bill: TableBill): boolean {
  return bill.mine.orders.length > 0 && bill.others.orders.length > 0;
}

/**
 * How many already-paid rows are shown before folding them away.
 *
 * What was paid is reference, not what you came to collect. A long list above
 * the total pushes the very number the waiter opened the dialog to read off
 * the screen, so past this it is summarised and opens on a tap. Three fit
 * without getting in the way.
 */
export const PAID_LINES_SHOWN = 3;

/**
 * The service charge as the percentage it was, when it was one.
 *
 * Every order is priced with the restaurant's percentage at the time, so on a
 * bill it is usually a round number; when orders from before and after a
 * change are mixed it is not, and the line is labelled without one rather than
 * with a figure nobody set.
 */
export function servicePercent(part: number, of: number): number {
  if (part <= 0 || of <= 0) return 0;
  const pct = (part / of) * 100;
  return Math.abs(pct - Math.round(pct)) < 0.05 ? Math.round(pct) : 0;
}
