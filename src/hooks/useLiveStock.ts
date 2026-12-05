"use client";

import { useStaffLiveRefresh } from "./useStaffLiveRefresh";

/** Reread the staff menu, stock, and other server data together after a stock notice. */
export function useLiveStock(restaurantId: string): void {
  useStaffLiveRefresh("menu_items", restaurantId);
}
