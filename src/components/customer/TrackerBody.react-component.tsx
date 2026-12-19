"use client";

import { orderCode, type OrderStatus } from "@/lib/types";
import type { TrackedOrder } from "@/lib/order-tracking";
import { useLocale, useT } from "@/lib/i18n/context";
import { dateLocale } from "@/lib/format";
import { formatPickupTime } from "@/lib/pickup-mode";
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
  awaiting_payment: { headlineKey: "tracker.confirming", Glyph: StatusReceivedIcon },
  cancelled: { headlineKey: "tracker.cancelled", Glyph: CloseIcon },
  refunded: { headlineKey: "tracker.refunded", Glyph: CloseIcon },
  picked_up: { headlineKey: "tracker.pickupPicked_up", Glyph: StatusReadyIcon },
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
  const { locale } = useLocale();
  const pickup = order.fulfilment === "pickup" ? order.pickup : null;
  const payState = payStateOf(order);
  const refunded = Boolean(order.returnSummary && order.returnSummary.returned >= order.returnSummary.paid);
  const pickupResolved = pickup?.status === "cancelled" || pickup?.status === "refunded";
  const cancelled = order.status === "cancelled" || order.written_off === true || pickupResolved;
  const status = pickup ? pickup.status : cancelled ? "cancelled" : refunded ? "refunded" : toDisplayStatus(order.status);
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
        {pickup ? (
          <div className="tt-card tt-p-5" data-pickup-status={pickup.status}>
            <strong>{t("tracker.pickupReference", { ref: pickup.handoff_ref })}</strong>
            <p className="tt-muted">{t("tracker.pickupPromised", { time: formatPickupTime(new Date(pickup.promised_at), pickup.time_zone, dateLocale(locale)) })}</p>
            <p className="tt-m-0">{t(`tracker.pickup${pickup.status[0].toUpperCase()}${pickup.status.slice(1)}`)}</p>
          </div>
        ) : !cancelled && <OrderStatusTimeline status={toDisplayStatus(order.status)} tableLabel={order.table_label} />}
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
        {!cancelled && !pickup && <TrackerPayState order={order} state={payState} onTicket={onTicket} />}
      </div>
    </>
  );
}
