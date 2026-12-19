"use client";

import { useStaffLiveRefresh } from "./useStaffLiveRefresh";

/** Reread staff order views along with their server data. */
export function useLiveOrders(restaurantId: string, tableOrdersOnly = false) {
  return useStaffLiveRefresh("orders", restaurantId, { tableOrdersOnly });
}
