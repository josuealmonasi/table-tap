"use client";

import { useMemo } from "react";
import type { TableStatus } from "@/lib/table-status";
import { useLiveOrders } from "./useLiveOrders";

export function useLiveTableStatuses(
  restaurantId: string,
  statuses: Record<string, TableStatus>,
): Map<string, TableStatus> {
  // The refreshed page supplies both the table list and its balances.
  useLiveOrders(restaurantId);
  return useMemo(() => new Map(Object.entries(statuses ?? {})), [statuses]);
}
