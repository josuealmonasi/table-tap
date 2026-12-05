"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { liveUpdatesEnabled } from "@/lib/supabase/live-updates";

const SETTLE_MS = 400;
const MAX_WAIT_MS = 2_000;

export function useStaffLiveRefresh(
  table: "orders" | "menu_items",
  restaurantId: string,
  { draft = false, tableOrdersOnly = false } = {},
) {
  const router = useRouter();
  const [transitioning, startRefresh] = useTransition();
  const [requested, setRequested] = useState(false);
  const mounted = useRef(false);
  const writes = useRef(0);
  const blocked = useRef(draft);
  const inFlight = useRef(false);
  const pending = useRef<{ since?: number } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const schedule = useCallback(() => {
    clearTimeout(timer.current);
    const canRefresh = () => mounted.current && writes.current === 0 && !blocked.current &&
      !inFlight.current && !document.hidden && navigator.onLine !== false;
    const batch = pending.current;
    if (!batch) return;
    if (!canRefresh()) {
      batch.since = undefined;
      return;
    }
    const now = Date.now();
    batch.since ??= now;
    const remaining = Math.max(0, MAX_WAIT_MS - (now - batch.since));
    timer.current = setTimeout(() => {
      if (!canRefresh()) {
        batch.since = undefined;
        return;
      }
      pending.current = null;
      inFlight.current = true;
      startRefresh(() => router.refresh());
    }, Math.min(SETTLE_MS, remaining));
  }, [router, startRefresh]);

  const invalidate = useCallback(() => {
    if (!mounted.current) return;
    pending.current ??= {};
    schedule();
  }, [schedule]);

  const refresh = useCallback(() => {
    if (!mounted.current) return;
    setRequested(true);
    invalidate();
  }, [invalidate]);

  // Stock changes can reach the socket while the local write is still answering.
  const hold = useCallback(() => {
    writes.current++;
    return () => {
      writes.current--;
      schedule();
    };
  }, [schedule]);

  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useLayoutEffect(() => {
    blocked.current = draft;
    if (!transitioning && inFlight.current) {
      inFlight.current = false;
      if (pending.current === null) setRequested(false);
    }
    schedule();
  }, [draft, transitioning, schedule]);

  useEffect(() => {
    let stopped = false;
    let removeChannel: (() => void) | undefined;
    let needsCatchUp = false;
    const returned = () => { if (!document.hidden) invalidate(); };
    document.addEventListener("visibilitychange", returned);
    window.addEventListener("online", returned);

    if (liveUpdatesEnabled()) void (async () => {
      const supabase = createClient();
      // The socket needs the staff session for the same RLS as the page.
      const { data: { session } } = await supabase.auth.getSession();
      if (stopped) return;
      if (session) supabase.realtime.setAuth(session.access_token);
      const channel = supabase
        .channel(`live-${table}-${restaurantId}`)
        .on("postgres_changes", {
          event: "*", schema: "public", table, filter: `restaurant_id=eq.${restaurantId}`,
        }, payload => {
          if (stopped) return;
          if (tableOrdersOnly) {
            const current = "table_id" in payload.new && payload.new.table_id;
            const previous = "table_id" in payload.old && payload.old.table_id;
            if (!current && !previous) return;
          }
          invalidate();
        })
        .subscribe(status => {
          if (stopped) return;
          // Errors leave the page as it was. Only a successful join can
          // close a gap in the stream, including after a failed first join.
          if (status === "SUBSCRIBED" && needsCatchUp) invalidate();
          needsCatchUp = true;
        });
      removeChannel = () => { void supabase.removeChannel(channel); };
    })();

    return () => {
      stopped = true;
      clearTimeout(timer.current);
      pending.current = null;
      document.removeEventListener("visibilitychange", returned);
      window.removeEventListener("online", returned);
      removeChannel?.();
    };
  }, [table, tableOrdersOnly, restaurantId, invalidate]);

  return { refresh, invalidate, hold, refreshing: requested || transitioning };
}
