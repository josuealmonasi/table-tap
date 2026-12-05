"use client";

import { useEffect, useMemo } from "react";
import { pollAfterSettle } from "@/lib/poll-after-settle";
import type { TableStatus } from "@/lib/table-status";
import { useLiveOrders } from "./useLiveOrders";

const BALANCE_EVERY_MS = 30_000;

export function useLiveTableStatuses(restaurantId: string, statuses: Record<string, TableStatus>) {
  const { refresh, invalidate } = useLiveOrders(restaurantId, true);
  // A payment changes no order row, so no realtime event says a balance moved
  // (sweep-live 5). Read again every 30 s while the page is visible, through
  // the same coordinator, so an open draft is never wiped.
  useEffect(() => {
    const poll = pollAfterSettle(async () => { invalidate(); }, BALANCE_EVERY_MS, { immediate: false, pauseWhenHidden: true });
    return () => poll.stop();
  }, [invalidate]);
  const statusMap = useMemo(() => new Map(Object.entries(statuses ?? {})), [statuses]);
  return { statusMap, refresh };
}
