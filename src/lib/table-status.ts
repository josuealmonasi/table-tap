import { unpaidOrders } from "@/lib/table-bill";
import type { Order } from "@/lib/types";
import { currencyBalances, type CurrencyBalance } from "@/lib/currency-balances";

/**
 * Whether a table is free for the next party.
 *
 * There is no occupancy flag to keep in step — a table is taken exactly when
 * somebody sitting at it still owes for something, and free the moment that
 * stops being true. Everyone paying in full frees it; so does cancelling a
 * walkout, which is the same fact arrived at differently.
 *
 * Derived rather than stored, because a flag someone forgets to clear is worse
 * than no flag at all: it would show a table as taken all evening after the
 * party had left.
 *
 * Counts everything outstanding, however old. A debt nobody resolved is still
 * a debt, and telling the floor a table is free while it owes MX$105 is the
 * opposite of useful — it is the bill's own age limit that keeps the next
 * party from being charged for it, not a number hidden from staff.
 */
export interface TableStatus {
  balances?: CurrencyBalance[];
  /** Nobody owes anything: safe to seat. */
  free: boolean;
  /** What is still outstanding, when it isn't. */
  owed: number;
  /** How many orders that covers. */
  orders: number;
}

type TableOrder = Pick<Order, "table_id" | "status" | "paid" | "written_off" | "account_id" | "currency" | "total" | "collected">;

export function tableStatuses(orders: TableOrder[]): Map<string, TableStatus> {
  const byTable = new Map<string, TableStatus>();

  for (const order of unpaidOrders(orders)) {
    if (!order.table_id) continue;
    const found = byTable.get(order.table_id) ?? { free: false, owed: 0, orders: 0 };
    if (order.currency) {
      found.balances = currencyBalances([...(found.balances ?? []), { currency: order.currency, amount: Number(order.total) - Number(order.collected ?? 0) }]);
      found.owed = found.balances.length === 1 ? found.balances[0].amount : 0;
    } else found.owed = Math.round((found.owed + Number(order.total) - Number(order.collected ?? 0)) * 100) / 100;
    found.orders += 1;
    byTable.set(order.table_id, found);
  }

  return byTable;
}

/** A table nobody has ordered from is free. */
export function statusFor(
  statuses: Map<string, TableStatus>,
  tableId: string,
): TableStatus {
  return statuses.get(tableId) ?? { free: true, owed: 0, orders: 0 };
}
