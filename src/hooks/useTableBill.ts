"use client";

import { pollAfterSettle } from "@/lib/poll-after-settle";
import { useCallback, useEffect, useRef, useState } from "react";
import { myOrderIds } from "@/lib/my-orders";
import { recallSitting } from "@/lib/table-binding";
import { tableBill, type TableBill } from "@/lib/table-bill";
import type { Order } from "@/lib/types";
import { BILL_POLL_MS } from "@/lib/poll";
import type { PhoneMembership } from "@/lib/table-member-client";

interface BillReader {
  refresh: () => Promise<void>;
  refreshAfterCurrent: () => Promise<void>;
  update: (watching: boolean, admissionKey: string) => void;
}

/**
 * What the table owes, kept roughly current while the diners sit there.
 *
 * Orders are unreadable to customers, so this goes through /api/bill rather
 * than the database. It refreshes when the diner returns to the tab — the
 * moment they are most likely to be about to settle, and the moment someone
 * else at the table may have added to it.
 */
export function useTableBill(
  restaurantId: string,
  tableId: string | null,
  /** True while the diner is looking at the bill, which is when it must be live. */
  watching = false,
  admission?: Pick<PhoneMembership, "status" | "sessionId" | "provisional"> | null,
): {
  bill: TableBill | null;
  loading: boolean;
  reload: () => void;
  reloadAfterOrder: () => void;
  /** A waiter opened this bill and is settling it in person. */
  staffBill: boolean;
  /** How many devices have ordered on this table — the most ways its bill
   *  can be divided. */
  party: number;
  /** The table has frozen a split: it settles through the shares now. */
  dividing: boolean;
} {
  const [orders, setOrders] = useState<Order[] | null>(null);
  const [staffBill, setStaffBill] = useState(false);
  const [party, setParty] = useState(0);
  const [dividing, setDividing] = useState(false);
  const [loading, setLoading] = useState(false);
  const reader = useRef<BillReader | null>(null);
  const admissionKey = `${admission?.status ?? ""}:${admission?.sessionId ?? ""}:${admission?.provisional === true}`;

  const reload = useCallback(() => { void reader.current?.refresh(); }, []);
  const reloadAfterOrder = useCallback(() => { void reader.current?.refreshAfterCurrent(); }, []);

  useEffect(() => {
    if (!tableId) { setLoading(false); return; }
    let currentSignal: AbortSignal | undefined;
    let previousAdmission: string | undefined;
    let billOpen = false;
    const read = async (signal: AbortSignal): Promise<void> => {
      if (signal.aborted) return;
      currentSignal = signal;
      setLoading(true);
      // Our own sitting, so a bill we opened stays ours to settle.
      const sitting = recallSitting(restaurantId);
      const mine = sitting?.tableId === tableId ? `&sessionId=${sitting.sessionId}` : "";
      try {
        const r = await fetch(`/api/bill?restaurantId=${restaurantId}&tableId=${tableId}${mine}&own=${encodeURIComponent(myOrderIds(restaurantId).join(","))}`, { signal });
        if (signal.aborted) return;
        if (r.status === 403) { setOrders(null); return; }
        if (!r.ok) return;
        const d = await r.json();
        if (signal.aborted) return;
        setOrders(d.orders ?? []);
        setStaffBill(Boolean(d.staffBill));
        setParty(Number(d.party) || 0);
        setDividing(Boolean(d.dividing));
      } catch {
        // Keep the last known bill. An empty bill would look settled.
      } finally {
        if (currentSignal === signal) setLoading(false);
      }
    };
    const poll = pollAfterSettle(read, BILL_POLL_MS, {
      immediate: false, pauseWhenHidden: true, refreshOnVisible: true, refreshOnFocus: true, cancelOnStop: true,
    }, () => billOpen ? BILL_POLL_MS : null);
    reader.current = {
      refresh: poll.refresh,
      refreshAfterCurrent: poll.refreshAfterCurrent,
      update(nextWatching, nextAdmission) {
        billOpen = nextWatching;
        const admissionChanged = previousAdmission !== undefined && previousAdmission !== nextAdmission;
        previousAdmission = nextAdmission;
        void (admissionChanged ? poll.refreshAfterCurrent() : poll.refresh());
      },
    };
    return () => {
      currentSignal = undefined;
      reader.current = null;
      poll.stop();
    };
  }, [restaurantId, tableId]);

  useEffect(() => {
    reader.current?.update(watching, admissionKey);
  }, [restaurantId, tableId, watching, admissionKey]);

  return {
    // Which of these are "mine" is read at render: the phone may have placed an
    // order since the last fetch.
    bill: orders ? tableBill(orders, myOrderIds(restaurantId)) : null,
    loading,
    reload,
    reloadAfterOrder,
    staffBill,
    party,
    dividing,
  };
}
