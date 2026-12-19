"use client";

import { useStaffLiveRefresh } from "./useStaffLiveRefresh";

/** Reread the staff menu and other server data after stock notices or local writes. */
export function useLiveStock(restaurantId: string, draft = false) {
  return useStaffLiveRefresh("menu_items", restaurantId, { draft });
}
