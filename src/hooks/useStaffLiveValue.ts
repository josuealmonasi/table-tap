"use client";

import { useEffect, useState } from "react";
import { pollAfterSettle } from "@/lib/poll-after-settle";
import { liveUpdatesEnabled } from "@/lib/supabase/live-updates";

const READ_EVERY_MS = 30_000;

/** Refresh data outside the Realtime publication without rerendering the page on the server. */
export function useStaffLiveValue<T>(
  path: "/api/table-order" | "/api/cash-shift",
  restaurantId: string,
  initial: T,
  enabled = true,
): T {
  const [live, setLive] = useState<{ restaurantId: string; initial: T; value: T }>();

  useEffect(() => {
    if (!enabled || !liveUpdatesEnabled()) return;
    const poll = pollAfterSettle(async signal => {
      if (document.hidden || navigator.onLine === false) return;
      try {
        const response = await fetch(path, { cache: "no-store", signal });
        if (!response.ok) return;
        const value = await response.json() as T;
        if (!signal.aborted) {
          setLive(previous => previous?.restaurantId === restaurantId &&
            previous.initial === initial && Object.is(previous.value, value)
            ? previous : { restaurantId, initial, value });
        }
      } catch {
        // A failed background read leaves the last confirmed value on screen.
      }
    }, READ_EVERY_MS, {
      immediate: false, pauseWhenHidden: true, refreshOnVisible: true, cancelOnStop: true,
    });
    const reconnect = () => { void poll.refresh(); };
    window.addEventListener("online", reconnect);
    return () => {
      window.removeEventListener("online", reconnect);
      poll.stop();
    };
  }, [path, restaurantId, initial, enabled]);

  return enabled && live?.restaurantId === restaurantId && live.initial === initial ? live.value : initial;
}
