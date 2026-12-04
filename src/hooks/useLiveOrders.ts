"use client";

import { useStaffLiveRefresh } from "./useStaffLiveRefresh";

/** Invalidate the staff order view, using its own reader when it has one. */
export function useLiveOrders(restaurantId: string, read?: () => Promise<boolean>): void {
  useStaffLiveRefresh("orders", restaurantId, read);
}
