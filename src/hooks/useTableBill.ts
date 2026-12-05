"use client";

import { boundedRead, eitherSignal, pollAfterSettle } from "@/lib/poll-after-settle";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { myOrderIds } from "@/lib/my-orders";
import { recallSitting } from "@/lib/table-binding";
import { tableBill, type TableBill } from "@/lib/table-bill";
import type { Order } from "@/lib/types";
import { BILL_POLL_MS, SPLIT_POLL_MS } from "@/lib/poll";
import type { PhoneMembership } from "@/lib/table-member-client";
import { readDinerSplit, type DinerSplitPoll, type DinerSplitRead, type DinerSplitWatch } from "@/lib/diner-split-read";

interface BillReader {
  refresh: (afterCurrent?: boolean) => void;
  refreshSplit: DinerSplitPoll["refresh"];
  splitChanged: () => void;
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
  splitPoll: DinerSplitPoll;
} {
  const [orders, setOrders] = useState<Order[] | null>(null);
  const [staffBill, setStaffBill] = useState(false);
  const [party, setParty] = useState(0);
  const [dividing, setDividing] = useState(false);
  const [loading, setLoading] = useState(false);
  const reader = useRef<BillReader | null>(null);
  const splitWatch = useRef<DinerSplitWatch | null>(null);
  const admissionKey = `${admission?.status ?? ""}:${admission?.sessionId ?? ""}:${admission?.provisional === true}`;

  const reload = useCallback(() => { reader.current?.refresh(); }, []);
  const reloadAfterOrder = useCallback(() => { reader.current?.refresh(true); }, []);
  const splitPoll = useMemo<DinerSplitPoll>(() => ({
    watch(watch) {
      splitWatch.current = watch;
      reader.current?.splitChanged();
      return () => {
        if (splitWatch.current !== watch) return;
        splitWatch.current = null;
        reader.current?.splitChanged();
      };
    },
    refresh: watch => reader.current?.refreshSplit(watch) ?? Promise.resolve(undefined),
  }), []);

  useEffect(() => {
    if (!tableId) { setLoading(false); return; }
    let currentSignal: AbortSignal | undefined;
    let previousAdmission: string | undefined;
    let billOpen = false;
    let billDueAt = 0;
    const activeWatch = () => billOpen ? splitWatch.current : null;
    const options = { immediate: false, pauseWhenHidden: true, cancelOnStop: true };
    const bills = pollAfterSettle(async (signal, scheduled) => {
      if (scheduled && activeWatch()) return;
      currentSignal = signal;
      const watch = activeWatch();
      setLoading(true);
      const settled = () => {
        if (currentSignal !== signal) return;
        currentSignal = undefined;
        billDueAt = Date.now() + BILL_POLL_MS;
        setLoading(false);
      };
      signal.addEventListener("abort", settled, { once: true });
      // Our own sitting, so a bill we opened stays ours to settle.
      const sitting = recallSitting(restaurantId);
      const mine = sitting?.tableId === tableId ? `&sessionId=${sitting.sessionId}` : "";
      const split = watch ? `&splitSessionId=${encodeURIComponent(watch.sessionId)}&splitOwn=${encodeURIComponent(watch.own)}` : "";
      try {
        const r = await fetch(`/api/bill?restaurantId=${restaurantId}&tableId=${tableId}${mine}&own=${encodeURIComponent(myOrderIds(restaurantId).join(","))}${split}`, { signal });
        if (signal.aborted) return;
        if (r.status === 403) { setOrders(null); return; }
        if (!r.ok) return;
        const d = await r.json();
        if (signal.aborted) return;
        setOrders(d.orders ?? []);
        setStaffBill(Boolean(d.staffBill));
        setParty(Number(d.party) || 0);
        setDividing(Boolean(d.dividing));
        return { watch, result: d.splitState as DinerSplitRead | undefined };
      } catch {
        // Keep the last known bill. An empty bill would look settled.
      } finally {
        signal.removeEventListener("abort", settled);
        settled();
      }
    }, BILL_POLL_MS, options, () => billOpen && !activeWatch() ? BILL_POLL_MS : null);

    const splits = pollAfterSettle(async (signal, scheduled) => {
      const watch = activeWatch();
      if (!watch) return;
      const current = () => !signal.aborted && activeWatch() === watch;
      // Give the combined response one split interval. The bill can still
      // finish on its own deadline, but only this attempt can publish a split.
      const billInFlight = Boolean(currentSignal);
      const combine = !billInFlight && (!scheduled || Date.now() >= billDueAt);
      if (combine) {
        const combined = await boundedRead(bills.refreshAfterCurrent, SPLIT_POLL_MS).catch(() => undefined);
        if (!current()) return;
        if (combined?.watch === watch && combined.result) {
          watch.receive(combined.result);
          return combined.result;
        }
      }
      if (combine || billInFlight) watch.receive(undefined, true);
      if (document.visibilityState === "hidden") return;
      const result = await boundedRead(deadline => readDinerSplit(watch.url, eitherSignal(deadline, signal)), SPLIT_POLL_MS)
        .catch(() => undefined);
      if (!current()) return;
      watch.receive(result);
      return result;
    }, SPLIT_POLL_MS, options, () => activeWatch()
      ? currentSignal ? SPLIT_POLL_MS : Math.min(SPLIT_POLL_MS, Math.max(0, billDueAt - Date.now()))
      : null);

    const billReader: BillReader = {
      refresh(afterCurrent) {
        const poll = activeWatch() ? splits : bills;
        if (afterCurrent && poll === splits && currentSignal) void bills.refreshAfterCurrent();
        void (afterCurrent ? poll.refreshAfterCurrent() : poll.refresh());
      },
      async refreshSplit(watch) {
        if (activeWatch() !== watch) return;
        const result = await splits.refreshAfterCurrent();
        if (activeWatch() === watch) return result;
      },
      splitChanged() {
        if (activeWatch()) void splits.refreshAfterCurrent();
        else if (billOpen) queueMicrotask(() => {
          if (billOpen && !activeWatch()) void bills.refresh();
        });
      },
      update(nextWatching, nextAdmission) {
        billOpen = nextWatching;
        const admissionChanged = previousAdmission !== undefined && previousAdmission !== nextAdmission;
        previousAdmission = nextAdmission;
        if (billOpen && !activeWatch()) {
          // Let a split watching this same render register before starting a bill-only read.
          queueMicrotask(() => { if (!activeWatch()) billReader.refresh(admissionChanged); });
        } else billReader.refresh(admissionChanged);
      },
    };
    reader.current = billReader;
    const visible = () => { if (document.visibilityState !== "hidden") billReader.refresh(); };
    document.addEventListener("visibilitychange", visible);
    window.addEventListener("focus", visible);
    return () => {
      currentSignal = undefined;
      reader.current = null;
      splits.stop();
      bills.stop();
      document.removeEventListener("visibilitychange", visible);
      window.removeEventListener("focus", visible);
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
    splitPoll,
  };
}
