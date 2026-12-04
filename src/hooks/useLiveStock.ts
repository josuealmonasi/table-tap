"use client";

import { useCallback, useMemo, useState } from "react";
import { IDS_PER_READ } from "@/lib/paged";
import { createClient } from "@/lib/supabase/client";
import type { MenuItem } from "@/lib/types";
import { useStaffLiveRefresh } from "./useStaffLiveRefresh";

function stockOnly(previous: MenuItem, current: MenuItem): boolean {
  // Availability also controls which combos the server includes in the menu.
  const { stock: _previousStock, stock_epoch: _previousEpoch, stock_auto_off: _previousAutoOff, ...previousMenu } = previous;
  const { stock: _currentStock, stock_epoch: _currentEpoch, stock_auto_off: _currentAutoOff, ...currentMenu } = current;
  return Object.entries(previousMenu).every(([key, value]) =>
    JSON.stringify(value) === JSON.stringify(currentMenu[key as keyof typeof currentMenu]),
  ) && Object.keys(previousMenu).length === Object.keys(currentMenu).length;
}

/** Refresh the stock of dishes already on the screen using the staff RLS reader. */
export function useLiveStock(restaurantId: string, items: MenuItem[], extras: MenuItem[]) {
  const menu = useMemo(() => new Map([...items, ...extras].map(item => [item.id, item])), [items, extras]);
  const [live, setLive] = useState<{ menu: typeof menu; rows: typeof menu }>();
  const read = useCallback(async (ids: string[]): Promise<boolean> => {
    if (ids.length > IDS_PER_READ || ids.some(id => !menu.has(id))) return false;
    try {
      const supabase = createClient();
      const { data: rows, error } = await supabase.from("menu_items").select("*")
        .eq("restaurant_id", restaurantId).in("id", ids).returns<MenuItem[]>();
      if (error || rows.length !== ids.length || rows.some(row => {
        const previous = menu.get(row.id);
        return !previous || !stockOnly(previous, row);
      })) return false;

      setLive(previous => {
        const updated = new Map(previous?.menu === menu ? previous.rows : []);
        for (const row of rows) updated.set(row.id, row);
        return { menu, rows: updated };
      });
      return true;
    } catch {
      return false;
    }
  }, [menu, restaurantId]);
  useStaffLiveRefresh("menu_items", restaurantId, read);

  return useMemo(() => {
    if (live?.menu !== menu) return { items, extras };
    const updated = (item: MenuItem) => live.rows.get(item.id) ?? item;
    return { items: items.map(updated), extras: extras.map(updated) };
  }, [live, menu, items, extras]);
}
