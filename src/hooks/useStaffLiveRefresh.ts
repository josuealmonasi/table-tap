"use client";

import { useEffect, useEffectEvent } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { liveUpdatesEnabled } from "@/lib/supabase/live-updates";

const SETTLE_MS = 400;

export function useStaffLiveRefresh(
  table: "orders" | "menu_items",
  restaurantId: string,
  read?: (ids: string[]) => Promise<boolean>,
): void {
  const router = useRouter();
  const readLatest = useEffectEvent((ids: string[]) => read?.(ids));

  useEffect(() => {
    const supabase = createClient();
    let channel: ReturnType<typeof supabase.channel> | undefined;
    let stopped = false;
    let connected = false;
    let subscribed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let reading = false;
    let full = false;
    const ids = new Set<string>();

    const schedule = (): void => {
      clearTimeout(timer);
      if (stopped || reading || document.hidden || (!full && !ids.size)) return;
      timer = setTimeout(() => void flush(), SETTLE_MS);
    };

    async function flush(): Promise<void> {
      if (stopped || document.hidden) return;
      const batch = [...ids];
      const refreshPage = full;
      ids.clear();
      full = false;
      reading = true;
      try {
        if (refreshPage || !(await readLatest(batch))) {
          if (!stopped) {
            if (document.hidden) full = true;
            else router.refresh();
          }
        }
      } finally {
        reading = false;
        schedule();
      }
    }

    const onVisibility = (): void => {
      // A quiet interval is indistinguishable from a missed notice.
      if (!document.hidden && (!connected || !ids.size)) full = true;
      schedule();
    };
    document.addEventListener("visibilitychange", onVisibility);

    if (liveUpdatesEnabled()) void (async () => {
      // The socket needs the staff session for the same RLS as the page.
      const { data: { session } } = await supabase.auth.getSession();
      if (stopped) return;
      if (session) supabase.realtime.setAuth(session.access_token);
      channel = supabase
        .channel(`live-${table}-${restaurantId}`)
        .on("postgres_changes", {
          event: "*", schema: "public", table, filter: `restaurant_id=eq.${restaurantId}`,
        }, payload => {
          const id: unknown = "id" in payload.new ? payload.new.id : undefined;
          if (typeof id === "string" && (table === "orders" || payload.eventType === "UPDATE")) ids.add(id);
          else full = true;
          schedule();
        })
        .subscribe(status => {
          if (stopped) return;
          connected = status === "SUBSCRIBED";
          if (!connected || subscribed) {
            full = true;
            schedule();
          }
          if (connected) subscribed = true;
        });
    })();

    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
      if (channel) void supabase.removeChannel(channel);
    };
  }, [table, restaurantId, router]);
}
