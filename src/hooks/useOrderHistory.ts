"use client";

import { useEffect, useRef, useState } from "react";
import useSWR from "swr";
import { createClient } from "@/lib/supabase/client";
import { filterValue, orderCodeRange, paymentCodeRange, tableLabelQuery } from "@/lib/order-code";
import type { Order } from "@/lib/types";
import { CLOSED_STATUSES } from "@/lib/order-status";
import { paymentOrderIds } from "@/hooks/usePaymentCodeOrders";

/** Ten reads as a list; more than that and the page is a wall again. */
export const HISTORY_PER_PAGE = 10;

/**
 * Which statuses a history search covers: closed orders when browsing, every
 * status when the search is a ticket code.
 *
 * A code names one sale, and the person holding its ticket wants THAT sale —
 * open, waiting on a card, or closed. Searched only among closed orders, an
 * ORD- code from a table still eating found nothing anywhere (owner report
 * 2026-12-01). Null means no status filter.
 */
export function historyStatuses(query: string): readonly string[] | null {
  return orderCodeRange(query) || paymentCodeRange(query) ? null : CLOSED_STATUSES;
}

async function fetchHistory([, restaurantId, page, debounced]: readonly [string, string, number, string]) {
  const from = (page - 1) * HISTORY_PER_PAGE;
  let request = createClient()
    .from("orders")
    .select("*", { count: "exact" })
    .eq("restaurant_id", restaurantId);
  const statuses = historyStatuses(debounced);
  if (statuses) request = request.in("status", [...statuses]);

  if (debounced && paymentCodeRange(debounced)) {
    // A split share's or part payment's receipt: its code names the payment,
    // which the server turns into the orders it paid for.
    const ids = await paymentOrderIds(debounced);
    if (!ids.length) return { restaurantId, orders: [] as Order[], total: 0 };
    request = request.in("id", ids);
  } else if (debounced) {
    // A code is a prefix of the id, so it becomes a range on the primary
    // key. Anything else is matched against the table it was served to and
    // the name the diner gave — the two other things anyone remembers
    // about an order, and the only two the person searching can see.
    //
    // `or()` takes one raw filter string and splits it on commas, so the
    // term is quoted before it goes anywhere near it. Without that, a diner
    // called "Perez, Juan" would not merely fail to be found: the half
    // after the comma would be read as another condition.
    const code = orderCodeRange(debounced);
    if (code) {
      request = request.gte("id", code.from).lte("id", code.to);
    } else {
      const table = filterValue(`%${tableLabelQuery(debounced)}%`);
      const name = filterValue(`%${debounced}%`);
      request = request.or(`table_label.ilike.${table},customer_name.ilike.${name}`);
    }
  }

  const { data, count, error } = await request
    .order("created_at", { ascending: false })
    .range(from, from + HISTORY_PER_PAGE - 1);
  if (error) throw error;
  return { restaurantId, orders: (data as Order[] | null) ?? [], total: count ?? 0 };
}

/**
 * Pages and searches the orders a restaurant has finished with.
 *
 * Read from the database a page at a time rather than filtered in the browser:
 * history is the one list that only ever grows, and the board was rendering
 * every order it had loaded — eighty-nine cards on a demo restaurant, and a
 * real one serves that before lunch. Searching server-side also means a code
 * from last month is findable, which it never was inside a loaded window.
 */
export function useOrderHistory(restaurantId: string, closedOnBoard = "") {
  const [page, setPage] = useState(1);
  const [query, setQuery] = useState("");

  // A new search restarts the list; page 4 of the old one means nothing here.
  useEffect(() => setPage(1), [query]);

  const [debounced, setDebounced] = useState("");
  useEffect(() => {
    const id = setTimeout(() => setDebounced(query.trim()), 250);
    return () => clearTimeout(id);
  }, [query]);

  const { data, error, isLoading, mutate } = useSWR(
    ["order-history", restaurantId, page, debounced] as const,
    fetchHistory,
    // No timer. History changes only when an order closes, and the board hears
    // that over realtime (`closedOnBoard`). Polled every 30 s it was a second
    // read-on-a-clock keeping Pedidos from ever going quiet.
    { keepPreviousData: true, refreshInterval: 0 },
  );
  // An order the live board saw close is the moment history changes.
  const seen = useRef(closedOnBoard);
  useEffect(() => {
    if (seen.current === closedOnBoard) return;
    seen.current = closedOnBoard;
    void mutate().catch(() => undefined);
  }, [closedOnBoard, mutate]);
  // Previous pages can remain useful during a failed read; another venue's
  // rows must never be shown while its replacement is loading or unavailable.
  const current = data?.restaurantId === restaurantId ? data : undefined;
  const orders = current?.orders ?? [];
  const total = current?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / HISTORY_PER_PAGE));
  const loading = isLoading && !current;
  async function retry(): Promise<void> {
    await mutate().catch(() => undefined);
  }

  return { orders, loading, error, retry, page, pages, total, setPage, query, setQuery };
}
