"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { liveUpdatesEnabled } from "@/lib/supabase/live-updates";

// A single order can change several rows.
const SETTLE_MS = 400;

export function useStaffLiveRefresh(
  table: "orders" | "menu_items",
  restaurantId: string,
): void {
  const router = useRouter();

  useEffect(() => {
    const supabase = createClient();
    let channel: ReturnType<typeof supabase.channel> | undefined;
    let stopped = false;
    let subscribed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const schedule = (): void => {
      clearTimeout(timer);
      if (stopped || document.hidden) return;
      timer = setTimeout(() => {
        if (!document.hidden) router.refresh();
      }, SETTLE_MS);
    };

    // Events received while hidden give no assurance that every change arrived.
    document.addEventListener("visibilitychange", schedule);

    if (liveUpdatesEnabled()) void (async () => {
      // The socket needs the staff session for the same RLS as the page.
      const { data: { session } } = await supabase.auth.getSession();
      if (stopped) return;
      if (session) supabase.realtime.setAuth(session.access_token);
      channel = supabase
        .channel(`live-${table}-${restaurantId}`)
        .on("postgres_changes", {
          event: "*", schema: "public", table, filter: `restaurant_id=eq.${restaurantId}`,
        }, schedule)
        .subscribe(status => {
          if (stopped) return;
          if (status !== "SUBSCRIBED" || subscribed) schedule();
          if (status === "SUBSCRIBED") subscribed = true;
        });
    })();

    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", schedule);
      if (channel) void supabase.removeChannel(channel);
    };
  }, [table, restaurantId, router]);
}
