"use client";

import { orderCode, type OrderStatus } from "@/lib/types";
import type { TrackedOrder } from "@/lib/order-tracking";
import { useT } from "@/lib/i18n/context";
import OrderStatusTimeline from "./OrderStatusTimeline.react-component";
import TrackedItemsCard from "./TrackedItemsCard.react-component";
import LoyaltyOffer from "./LoyaltyOffer.react-component";
import TrackerPayState, { payStateOf } from "./TrackerPayState.react-component";
import type { LoyaltyOfferInfo } from "@/lib/loyalty/offer";
import {
  BackIcon,
  CloseIcon,
  StatusPreparingIcon,
  StatusReadyIcon,
  StatusReceivedIcon,
} from "@/components/ui/icons.react-component";

/** Collapse the full order status into the three stages the diner sees. */
export function toDisplayStatus(status: OrderStatus): OrderStatus {
  if (status === "completed") return "ready";
  if (status === "pending_payment") return "received";
  return status;
}

const HERO: Record<string, { headlineKey: string; Glyph: typeof StatusReadyIcon }> = {
  cancelled: { headlineKey: "tracker.cancelled", Glyph: CloseIcon },
  ready: { headlineKey: "tracker.ready", Glyph: StatusReadyIcon },
  preparing: { headlineKey: "tracker.preparing", Glyph: StatusPreparingIcon },
  received: { headlineKey: "tracker.received", Glyph: StatusReceivedIcon },
};

/**
 * What the diner watches: the headline, the three stages, and what they
 * ordered. No page chrome, because this is shown two ways — as a screen on a
 * phone, and inside a dialog on a wide one — and the parts that differ are
 * exactly the chrome.
 */
export default function TrackerBody({
  order,
  onBack,
  loyalty = null,
  onTicket,
}: {
  order: TrackedOrder;
  /** The way out, in the corner every other screen keeps it in. */
  onBack: () => void;
  /** The visit card, offered once this order is paid. */
  loyalty?: LoyaltyOfferInfo | null;
  /** Opens the receipt and ticket flow, offered once the order is paid. */
  onTicket?: () => void;
}) {
  const t = useT();
  const cancelled = order.status === "cancelled" || order.written_off === true;
  const payState = payStateOf(order);
  const status = cancelled ? "cancelled" : toDisplayStatus(order.status);
  const hero = HERO[status] ?? HERO.received;

  return (
    <>
      <div className="tt-track-hero">
        {/* Top left, where this app already keeps a way back — the dish screen
            and the combo screen both put one here. It used to sit under
            everything, which on an unpaid order meant scrolling past a
            180px QR code to leave the screen. */}
        <button
          type="button"
          className="tt-back"
          onClick={onBack}
          aria-label={t("tracker.backToMenu")}
        >
          <BackIcon size={18} weight="bold" />
        </button>
        <hero.Glyph size={46} weight="duotone" />
        <h2 className="tt-serif tt-m-0 tt-text-22">
          {t(hero.headlineKey)}
        </h2>
        <div className="tt-sage tt-text-13 tt-mt-1">
          {orderCode(order.id)}
          {/* A name would help check what the cashier will call out, but a
              shared link cannot prove whose phone this is. The device keeps
              no name per order, so there is no name to show here. */}
        </div>
      </div>

      <div className="tt-track-body">
        {!cancelled && <OrderStatusTimeline status={status} tableLabel={order.table_label} />}
        <TrackedItemsCard
          items={order.items}
          total={order.total}
          currency={order.currency}
          paid={payState === "paid"}
          confirming={payState === "confirming"}
          cancelled={cancelled}
          returnSummary={order.returnSummary}
        />

        {/* Paid, and the restaurant runs a visit card: the moment to offer it,
            however the money came — online, at the till or to the waiter. */}
        {!cancelled && order.paid !== false && loyalty && <LoyaltyOffer offer={loyalty} />}

        {/* Paid: say so, and offer the ticket. Being confirmed by Stripe: say
            that, never "show this code to pay". Only while there is something
            to collect is there a code to scan — on a settled order it invites
            somebody to be charged twice. Placed after the total, which is the
            order it gets used in: this is what you owe, this is how they take it. */}
        {!cancelled && <TrackerPayState order={order} state={payState} onTicket={onTicket} />}
      </div>
    </>
  );
}
