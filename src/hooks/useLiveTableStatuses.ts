"use client";

import { useMemo } from "react";
import type { TableStatus } from "@/lib/table-status";
import { useLiveOrders } from "./useLiveOrders";

export function useLiveTableStatuses(restaurantId: string, statuses: Record<string, TableStatus>) {
  const { refresh } = useLiveOrders(restaurantId, true);
  const statusMap = useMemo(() => new Map(Object.entries(statuses ?? {})), [statuses]);
  return { statusMap, refresh };
}
