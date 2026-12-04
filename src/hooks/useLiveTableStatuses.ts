"use client";

import { useCallback, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { readTableStatuses } from "@/lib/read-table-statuses";
import type { TableStatus } from "@/lib/table-status";
import { useLiveOrders } from "./useLiveOrders";

type Statuses = Record<string, TableStatus>;

export function useLiveTableStatuses(restaurantId: string, initial: Statuses): Statuses {
  const [live, setLive] = useState<{ restaurantId: string; initial: Statuses; statuses: Statuses }>();
  const read = useCallback(async (): Promise<boolean> => {
    try {
      const statuses = await readTableStatuses(createClient(), restaurantId);
      setLive({ restaurantId, initial, statuses });
      return true;
    } catch {
      return false;
    }
  }, [restaurantId, initial]);
  useLiveOrders(restaurantId, read);
  return live?.restaurantId === restaurantId && live.initial === initial ? live.statuses : initial;
}
