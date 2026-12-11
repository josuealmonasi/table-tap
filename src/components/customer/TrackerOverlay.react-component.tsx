"use client";

import { pollAfterSettle } from "@/lib/poll-after-settle";
import { useEffect, useRef, useState } from "react";
import type { LoyaltyOfferInfo } from "@/lib/loyalty/offer";
import type { OrderStatus } from "@/lib/types";
import type { TrackedOrder } from "@/lib/order-tracking";
import { useIsDesktop } from "@/hooks/useIsDesktop";
import { forgetOrder, recallOrders, rememberRecentOrder } from "@/lib/recent-order";
import type { RateableDish } from "@/lib/ratings";
import RateDishesSheet from "./RateDishesSheet.react-component";
import { useT } from "@/lib/i18n/context";
import { Modal } from "@/components/ui/Modal.react-component";
import TrackerBody from "./TrackerBody.react-component";
import DetailOverlay from "./DetailOverlay.react-component";
import TrackerSkeleton from "./TrackerSkeleton.react-component";
import { TRACKER_POLL_MS } from "@/lib/poll";

const TERMINAL: OrderStatus[] = ["completed", "cancelled"];

/**
 * Nothing more is going to happen to this order.
 *
 * A written-off one belongs here whatever stage it is at: the floor cancelled
 * the table's debt, and polling on for a change the kitchen will never make
 * leaves the diner watching a dish that is not being cooked.
 */
export const over = (order: TrackedOrder): boolean =>
  order.written_off === true || order.status === "cancelled"
  // Delivered but not yet paid is not over: the payment, and the rating that
  // waits on it, still have to happen. Stopped at "completed", a pay-later
  // diner who paid in cash afterwards was never asked how it was (A8).
  || (TERMINAL.includes(order.status) && order.paid === true);

/**
 * The live order status, over the menu it came from.
 *
 * It is layered rather than routed to: a diner watching their food cook has
 * not left the restaurant, and taking the menu away to show three dots was
 * how a dialog ended up floating on an empty page. On a phone the overlay is
 * opaque and full-bleed, so it still reads as a screen; on a wide one it is
 * our dialog, with the menu visible behind it.
 */
export default function TrackerOverlay({
  orderId,
  initialOrder = null,
  onClose,
  onFinished,
  loyalty = null,
  onTicket,
}: {
  orderId: string;
  /** Present when the server already loaded it — the post-payment landing. */
  initialOrder?: TrackedOrder | null;
  onClose: () => void;
  onFinished?: (id: string) => void;
  /** The visit card, offered on the tracker once the order is paid. */
  loyalty?: LoyaltyOfferInfo | null;
  /** Opens the receipt and ticket flow for this order once it is paid. */
  onTicket?: (orderId: string) => void;
}) {
  const t = useT();
  const isDesktop = useIsDesktop();
  const [order, setOrder] = useState<TrackedOrder | null>(initialOrder);
  const callbacks = useRef({ onClose, onFinished });
  useEffect(() => { callbacks.current = { onClose, onFinished }; }, [onClose, onFinished]);

  // One fetch when opened from the menu, then a poll until the food is out.
  // Orders can't be read with the publishable key, so this route is the only
  // way to ask — polling it is the secure equivalent of a subscription.
  useEffect(() => {
    let active = true;

    async function read(signal?: AbortSignal): Promise<TrackedOrder | null> {
      try {
        const res = await fetch(`/api/order-status?id=${orderId}`, { signal });
        if (res.status === 404 && active) {
          poll.stop();
          callbacks.current.onFinished?.(orderId);
          callbacks.current.onClose();
          return null;
        }
        if (!res.ok) return null;
        const next = (await res.json()) as TrackedOrder;
        if (active) {
          if (over(next)) poll.stop();
          setOrder(next);
        }
        return next;
      } catch {
        return null; // transient: keep what we have and try again next tick
      }
    }

    if (order && over(order)) return;
    const poll = pollAfterSettle(read, TRACKER_POLL_MS, {
      immediate: !order, pauseWhenHidden: true, refreshOnVisible: true, cancelOnStop: true,
    });

    return () => {
      active = false;
      poll.stop();
    };
  }, [orderId, order]);

  // When the order finishes, that is the moment to ask how it was.
  //
  // Until now the only thing that asked were the service buttons, which only
  // exist at a table: anyone who ordered from the general QR — the counter,
  // takeaway, the whole Carta plan — never had a way to rate. Here they do,
  // because the tracker is seen by anyone who ordered.
  const [rateable, setRateable] = useState<RateableDish[]>([]);
  const asked = useRef(false);
  useEffect(() => {
    if (!order || asked.current) return;
    if (!over(order) || order.status === "cancelled" || order.written_off || !order.paid) return;
    asked.current = true; // once per order, not on every poll heartbeat
    void (async () => {
      try {
        const res = await fetch("/api/ratings/pending", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            restaurantId: order.restaurant_id,
            orderIds: recallOrders(order.restaurant_id),
          }),
        });
        const data = await res.json();
        if (Array.isArray(data.dishes) && data.dishes.length > 0) setRateable(data.dishes);
      } catch {
        // Nobody was asked to rate anything: silence is the right answer.
      }
    })();
  }, [order]);

  // Remember this order so the menu keeps offering a way back to it — and
  // forget it once it's done, so a stale "track your order" link disappears.
  useEffect(() => {
    if (!order) return;
    // Keyed by the table the order was placed at, so it is offered back only
    // at that table.
    if (over(order) || order.status === "completed") {
      if (callbacks.current.onFinished) callbacks.current.onFinished(order.id);
      else forgetOrder(order.restaurant_id, order.table_id, order.id);
    }
    else rememberRecentOrder(order.restaurant_id, order.id, order.table_id);
  }, [order]);

  // No language control of its own: the menu behind carries one, and a second
  // copy of it inside the dialog is just clutter.
  const content = (
    <div className="tt-track-shell">
      {order ? (
        <TrackerBody order={order} onBack={onClose} loyalty={loyalty}
          onTicket={onTicket ? () => onTicket(order.id) : undefined} />
      ) : (
        <TrackerSkeleton />
      )}
    </div>
  );

  // One sheet at a time. Rating replaces the tracker instead of opening on top
  // of it: two open dialogs fight over focus and cost two Escapes.
  const rating = (
    <RateDishesSheet
      open={rateable.length > 0}
      dishes={rateable}
      restaurantId={order?.restaurant_id ?? ""}
      onClose={() => {
        setRateable([]);
        onClose();
      }}
    />
  );

  if (isDesktop) {
    return (
      <>
        <Modal
          open={rateable.length === 0}
          onClose={onClose}
          maxWidth={520}
          label={t("tracker.title")}
        >
          <div className="tt-track-dialog">{content}</div>
        </Modal>
        {rating}
      </>
    );
  }

  return (
    <>
      {rateable.length === 0 && (
        <DetailOverlay label={t("tracker.title")} onClose={onClose}>
          {content}
        </DetailOverlay>
      )}
      {rating}
    </>
  );
}
