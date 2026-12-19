"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { liveUpdatesEnabled } from "@/lib/supabase/live-updates";
import { useT } from "@/lib/i18n/context";
import { useToast } from "@/components/ui/Toast.react-component";
import { readyToDeliver, type ReadyTable } from "@/lib/ready-tables";
import { orderCode, type Order } from "@/lib/types";
import { LIVE_FLOW } from "@/lib/order-flow";
import { everyRow } from "@/lib/paged";
import { pollAfterSettle } from "@/lib/poll-after-settle";

/**
 * A walk-in's order still with the kitchen. Never an order-ahead pickup: it is
 * prepaid, handed over by its own reference at the pickup desk, and completing
 * it from this strip is refused by the database (hand_over_pickup_v1).
 */
export function isCounterOrder(row: Pick<Order, "table_id" | "status" | "fulfilment">): boolean {
  return !row.table_id && LIVE_FLOW.includes(row.status) && row.fulfilment !== "pickup";
}

interface PickupSnapshot {
  restaurantId: string;
  orders: Order[];
}

/**
 * The counter's orders as they move through the kitchen, for the till to call
 * out the ready ones by code — quietly: the till is ringing up the next
 * customer, and a ping for every order it just rang would be noise.
 */
export function useCounterPickup(restaurantId: string, initial: Order[]): {
  ready: ReadyTable[];
  handOver: (pickup: ReadyTable) => Promise<void>;
} {
  const t = useT();
  const toast = useToast();
  const [snapshot, setSnapshot] = useState<PickupSnapshot>({ restaurantId, orders: initial });
  const orders = snapshot.restaurantId === restaurantId ? snapshot.orders : initial;
  const inRead = useRef<{ restaurantId: string; changes: Map<string, Order | null> } | null>(null);

  const changed = useCallback((id: string, row: Order | null) => {
    if (inRead.current?.restaurantId === restaurantId) inRead.current.changes.set(id, row);
    setSnapshot(previous => {
      if (previous.restaurantId !== restaurantId) return previous;
      const rest = previous.orders.filter(order => order.id !== id);
      if (!row && rest.length === previous.orders.length) return previous;
      return { restaurantId, orders: row ? [...rest, row] : rest };
    });
  }, [restaurantId]);

  useEffect(() => {
    setSnapshot(previous => previous.restaurantId === restaurantId ? previous : { restaurantId, orders: initial });
  }, [restaurantId, initial]);

  useEffect(() => {
    if (!liveUpdatesEnabled()) return;
    const supabase = createClient();
    let channel: ReturnType<typeof supabase.channel> | null = null;
    let stopped = false;
    let needsCatchUp = false;

    const poll = pollAfterSettle(async signal => {
      if (document.hidden || navigator.onLine === false) return;
      // Keep in-flight changes, including completed orders removed from the strip.
      const changes = new Map<string, Order | null>();
      inRead.current = { restaurantId, changes };
      try {
        const rows = await everyRow<Order>((from, to) => supabase.from("orders").select("*")
          .eq("restaurant_id", restaurantId).in("status", LIVE_FLOW).is("table_id", null)
          .eq("fulfilment", "standard").order("id").abortSignal(signal).range(from, to), "counter pickups");
        if (signal.aborted || stopped) return;
        const merged = new Map(rows.map(row => [row.id, row]));
        for (const [id, row] of changes) {
          if (row) merged.set(id, row);
          else merged.delete(id);
        }
        setSnapshot({ restaurantId, orders: [...merged.values()] });
      } finally {
        if (inRead.current?.changes === changes) inRead.current = null;
      }
    }, null, { immediate: false, cancelOnStop: true });

    const returned = () => {
      if (!document.hidden) void poll.refresh();
    };
    document.addEventListener("visibilitychange", returned);
    window.addEventListener("online", returned);

    void (async () => {
      // Orders are staff-only under RLS: the socket carries the session.
      const { data: { session } } = await supabase.auth.getSession();
      if (stopped) return;
      if (session) supabase.realtime.setAuth(session.access_token);
      channel = supabase
        .channel(`till-pickup-${restaurantId}`)
        .on(
          "postgres_changes",
          { event: "*", schema: "public", table: "orders", filter: `restaurant_id=eq.${restaurantId}` },
          payload => {
            if (stopped) return;
            if (payload.eventType === "DELETE") {
              if (typeof payload.old.id === "string") changed(payload.old.id, null);
              return;
            }
            const row = payload.new as Order;
            if (row.id) changed(row.id, isCounterOrder(row) ? row : null);
          },
        )
        .subscribe(status => {
          if (stopped) return;
          if (status === "SUBSCRIBED" && needsCatchUp && !document.hidden) void poll.refreshAfterCurrent();
          needsCatchUp = true;
        });
    })();
    return () => {
      stopped = true;
      poll.stop();
      document.removeEventListener("visibilitychange", returned);
      window.removeEventListener("online", returned);
      if (channel) void supabase.removeChannel(channel);
    };
  }, [restaurantId, changed]);

  /** The customer took it: the order is done. Only if it is still ready. */
  async function handOver(pickup: ReadyTable): Promise<void> {
    let failed = false;
    for (const id of pickup.orderIds) {
      let ok = false;
      try {
        const res = await fetch("/api/orders", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id, status: "completed", from: "ready", revision: orders.find(o => o.id === id)?.prep_revision ?? 0 }),
        });
        ok = res.ok;
      } catch {
        // Said below, like a refusal: the order is still on the board.
      }
      if (ok) changed(id, null);
      else {
        failed = true;
        toast(t("pos.pickupFailed", { code: orderCode(id) }), "error");
      }
    }
    if (!failed) toast(t("pos.pickedUp", { code: pickup.code ?? "" }));
  }

  return { ready: readyToDeliver(orders.filter(isCounterOrder)).filter(r => r.code !== null), handOver };
}
