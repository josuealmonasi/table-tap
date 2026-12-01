"use client";

import type { TrackedOrder } from "@/lib/order-tracking";
import { useT } from "@/lib/i18n/context";

export type PayState = "paid" | "confirming" | "owed";

/**
 * Where an order stands on money, as the diner should read it.
 *
 * `pending_payment` and unpaid is a card checkout Stripe has not confirmed
 * yet — the diner is back from paying before the webhook lands. It showed the
 * cash QR, "show this code to pay", to somebody who had just paid online
 * (2026-12-01). Only an order that is genuinely still owed — pay later, at
 * the till, or a divided bill with parts outstanding — asks to be collected.
 */
export function payStateOf(order: Pick<TrackedOrder, "paid" | "status">): PayState {
  if (order.paid !== false) return "paid";
  return order.status === "pending_payment" ? "confirming" : "owed";
}

interface TrackerPayStateProps {
  order: TrackedOrder;
  state: PayState;
  /** Opens the receipt and ticket flow for this order. */
  onTicket?: () => void;
}

/** The card under the total: paid with its ticket, being confirmed, or the code to collect. */
export default function TrackerPayState({ order, state, onTicket }: TrackerPayStateProps) {
  const t = useT();
  if (state === "paid") {
    return (
      <div className="tt-card tt-pay-qr" data-pay-state="paid">
        <strong>{t("tracker.paid")}</strong>
        <p className="tt-muted">{t("tracker.paidHint")}</p>
        {onTicket && (
          <button type="button" className="tt-btn tt-btn-secondary" style={{ width: "100%" }} onClick={onTicket}>
            {t("tracker.viewTicket")}
          </button>
        )}
      </div>
    );
  }
  if (state === "confirming") {
    return (
      <div className="tt-card tt-pay-qr" data-pay-state="confirming" role="status">
        <strong>{t("tracker.confirming")}</strong>
        <p className="tt-muted">{t("tracker.confirmingHint")}</p>
      </div>
    );
  }
  return (
    <div className="tt-card tt-pay-qr" data-pay-state="owed">
      <strong>{t("tracker.showToPay")}</strong>
      <p className="tt-muted">{t("tracker.showToPayHint")}</p>
      {/* Server-rendered so the QR library never ships to the client, and
          its own route so it is not re-sent with every five-second poll.

          A plain <img>: next/image does not optimise SVG, and pointing it
          at one needs `dangerouslyAllowSVG`, which turns on SVG handling
          for every image in the app to save nothing here. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={`/api/order-qr?id=${order.id}`} alt={t("tracker.showToPay")} width={180} height={180} />
    </div>
  );
}
