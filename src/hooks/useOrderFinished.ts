"use client";

import { pollAfterSettle } from "@/lib/poll-after-settle";
import { useEffect, useState } from "react";
import { ORDER_HEARTBEAT_MS } from "@/lib/poll";


/** For the diner an order ends when it is handed over, or cancelled. */
const DONE = ["completed", "cancelled"];

/**
 * Which of the orders this phone is following have finished.
 *
 * The "track my order" button was read from localStorage once, on mount, and
 * nothing looked again: the kitchen marked the order delivered and the button
 * stayed there, opening the tracker for something the diner had already
 * eaten. It only went away on reload, and reloading is not something you ask
 * of someone sitting at a table.
 *
 * It asks the public tracking endpoint, the same one the sheet uses: the diner
 * cannot read `orders` directly — their RLS forbids it and it should stay that
 * way — so there is no realtime to be had on this side.
 */
export function useFinishedOrders(orderIds: string[]): string[] {
  const [done, setDone] = useState<string[]>([]);
  // An array is a new value every render; its contents are what matter.
  const key = orderIds.join(",");

  useEffect(() => {
    setDone([]);
    const remaining = new Set(key ? key.split(",") : []);
    if (remaining.size === 0) return;

    let alive = true;
    const read = async (signal?: AbortSignal): Promise<void> => {
      // All of them each pass. A diner has one or two orders open, not
      // twenty — the cap on what is remembered keeps this small.
      const finished = await Promise.all(
        [...remaining].map(async id => {
          try {
            const res = await fetch(`/api/order-status?id=${id}`, { signal });
            if (res.status === 404) return id;
            if (!res.ok) return null;
            const order = (await res.json()) as { status?: string; written_off?: boolean };
            // Written off is finished too, and it is the one the kitchen never
            // marks: the floor cancels a table's debt, the orders keep
            // whatever stage they were at, and this phone went on offering to
            // follow three of them on a table that had been cleared.
            if (order.written_off) return id;
            return order.status && DONE.includes(order.status) ? id : null;
          } catch {
            // No network: try again on the next pass.
            return null;
          }
        }),
      );
      const out = finished.filter((id): id is string => id !== null);
      if (alive && out.length > 0) {
        for (const id of out) remaining.delete(id);
        setDone(prev => [...prev, ...out]);
        if (!remaining.size) poll.stop();
      }
    };

    // Only with the tab in view, like the menu refresh: a phone in a pocket has no
    // business asking, and the moment the diner looks again is exactly when being
    // up to date matters.
    // The background heartbeat, for the button sitting on the menu; the open
    // tracker goes faster.
    const poll = pollAfterSettle(read, ORDER_HEARTBEAT_MS, {
      pauseWhenHidden: true, refreshOnVisible: true, cancelOnStop: true,
    });
    return () => {
      alive = false;
      poll.stop();
    };
  }, [key]);

  return done;
}
