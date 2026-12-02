"use client";

import useSWR from "swr";
import { paymentCodeRange } from "@/lib/order-code";

/** The orders a `PAY-` code paid for, from the server: the ledger is not the browser's to read. */
export async function paymentOrderIds(code: string): Promise<string[]> {
  let res: Response;
  try {
    res = await fetch(`/api/orders/by-payment?code=${encodeURIComponent(code)}`, { cache: "no-store" });
  } catch (err) {
    // Offline: SWR holds the error and the list says the read failed.
    throw new Error(`payment code lookup did not answer: ${String(err)}`);
  }
  if (!res.ok) throw new Error(`payment code lookup answered ${res.status}`);
  const body = (await res.json()) as { orderIds?: string[] };
  return body.orderIds ?? [];
}

/**
 * What a search box should filter by when somebody types a `PAY-` code.
 *
 * Null when the query is not a payment code, so the box searches as before;
 * otherwise the orders that payment paid for (empty while loading or when it
 * paid for nothing here).
 */
export function usePaymentCodeOrders(query: string): { orderIds: string[]; loading: boolean; failed: boolean } | null {
  const code = paymentCodeRange(query) ? query.trim().toUpperCase() : null;
  const { data, error, isLoading } = useSWR(code ? ["payment-code-orders", code] as const : null,
    ([, c]) => paymentOrderIds(c), { refreshInterval: 0, revalidateOnFocus: false });
  if (!code) return null;
  return { orderIds: data ?? [], loading: isLoading, failed: Boolean(error) };
}
