"use client";

import { useStaffLiveRefresh } from "./useStaffLiveRefresh";

/** Reread staff order views along with their server data, such as the table list. */
export function useLiveOrders(restaurantId: string): void {
  useStaffLiveRefresh("orders", restaurantId);
}
