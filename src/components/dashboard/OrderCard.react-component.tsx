"use client";

import { useEffect, useRef, useState } from "react";
import { formatMoney, dateLocale } from "@/lib/format";
import { backwardOptions } from "@/lib/order-flow";
import { MoveToIcon, OrderNoteIcon } from "@/components/ui/icons.react-component";
import { type Order, type OrderStatus } from "@/lib/types";
import { boardOrderCode, hasOrderMoney, pickupLabel, type BoardOrder, type KitchenLine } from "@/lib/kitchen-ticket";
import OrderDetailDialog from "./OrderDetailDialog.react-component";
import OrderLineAdditions from "./OrderLineAdditions.react-component";
import TicketWait from "./TicketWait.react-component";
import { DEFAULT_TICKET_LATE_MINUTES, DEFAULT_TICKET_WARN_MINUTES } from "@/lib/ticket-wait";
import { STATUS_META, statusMeta } from "@/lib/order-status";
import { useLocale, useT } from "@/lib/i18n/context";
import { linesAt, stationDone, stationsOf, type Station } from "@/lib/stations";
import { modsOf } from "@/lib/ticket";


/** Map an order's current status to the button that advances it. */
function nextAction(
  status: OrderStatus,
): { labelKey: string; to: OrderStatus; variant: string } | null {
  if (status === "received")
    return {
      labelKey: "orders.startPreparing",
      to: "preparing",
      variant: "tt-btn-primary",
    };
  if (status === "preparing")
    return { labelKey: "orders.markReady", to: "ready", variant: "tt-btn-success" };
  if (status === "ready")
    return { labelKey: "orders.complete", to: "completed", variant: "tt-btn-ghost" };
  return null;
}

interface OrderCardProps {
  order: BoardOrder;
  currency: string;
  onAdvance: (id: string, status: OrderStatus) => void;
  /** Cancel + refund; offered on new/preparing orders only. */
  onCancel?: (order: Order) => void;
  /** False for waiters: complete only, no stage moves. */
  canMove?: boolean;
  /** The station whose view this is; null shows the whole order. */
  station?: Station | null;
  /** This station has finished its part. */
  onStationReady?: (id: string, station: Station) => void;
  /** The restaurant's thresholds for a ticket that has waited too long. */
  warnMinutes?: number;
  lateMinutes?: number;
  /**
   * The restaurant's own zone. Without it a ticket showed the time on the
   * viewer's device, so a manager travelling, or a tablet set to UTC, read
   * 7:27 p.m. for an order placed at 1:27 p.m. in Mexico City.
   */
  timeZone?: string;
}

/** One board ticket: preparation facts, an advance button, and money for the floor. */
export default function OrderCard({
  order,
  currency,
  onAdvance,
  onCancel,
  canMove = true,
  station = null,
  onStationReady,
  warnMinutes = DEFAULT_TICKET_WARN_MINUTES,
  lateMinutes = DEFAULT_TICKET_LATE_MINUTES,
  timeZone,
}: OrderCardProps) {
  const t = useT();
  const money = hasOrderMoney(order) ? order : null;
  const { locale } = useLocale();
  const meta = statusMeta(order.status);
  const pickup = pickupLabel(order);
  // A pickup leaves by its handoff at the counter, never from the board.
  const action = pickup && order.status === "ready" ? null : nextAction(order.status);
  // A waiter closes out a handed-over order and nothing else; the kitchen
  // owns every other stage change.
  const moveBack = canMove ? backwardOptions(order.status) : [];
  const canAdvance = canMove || action?.to === "completed";
  const [moveOpen, setMoveOpen] = useState(false);
  const [detail, setDetail] = useState(false);
  const moveRef = useRef<HTMLDivElement>(null);

  // Close on a click anywhere else, the way every other menu in the app does.
  useEffect(() => {
    if (!moveOpen) return;
    const onDown = (e: MouseEvent) => {
      if (!moveRef.current?.contains(e.target as Node)) setMoveOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [moveOpen]);
  const cancellable = order.status === "received" || order.status === "preparing";
  // In a station's view, finishing means finishing that station's part: the
  // order is ready when every station it needs has.
  const stations = stationsOf(order);
  const partOfMany = stations.length > 1;
  const stationTurn = station !== null && cancellable && canMove;
  const lines = linesAt<KitchenLine>(order, station);
  const placedAt = new Date(order.created_at).toLocaleTimeString(dateLocale(locale), {
    hour: "2-digit",
    minute: "2-digit",
    timeZone,
  });

  return (
    <div
      className="tt-order-card tt-order-card-open"
      style={{ borderLeft: `4px solid ${meta.color}` }}
      role="button"
      tabIndex={0}
      aria-label={t("orders.openDetail", { code: boardOrderCode(order) })}
      // The card opens the detail; the buttons on it keep doing their own job,
      // which is why every control below stops the click from reaching here.
      onClick={() => setDetail(true)}
      onKeyDown={e => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          setDetail(true);
        }
      }}
    >
      {/* The dialog renders inside this card, so its clicks would bubble
          back into the card's own handler — closing it reopened it in the
          same gesture, which is why it looked like it couldn't be closed. */}
      <div onClick={e => e.stopPropagation()} role="presentation">
        <OrderDetailDialog
          order={order}
          currency={money?.currency ?? currency}
          open={detail}
          onClose={() => setDetail(false)}
        />
      </div>
      {/* Two rows, each with an anchor on both sides: what the order is
          (table, code) above how it stands (placed at, status). The code used
          to sit under the table name where it read as a subtitle rather than
          the other half of the identity. */}
      <div className="tt-order-head">
        <div className="tt-row">
          <strong className="tt-text-16">
            {/* A general-QR order has no table: it used to read a bare "Mesa"
                with a gap where the number goes. The thing worth knowing about
                it is precisely that there is no table to carry it to. */}
            {order.table_label
              ? t("dash.tableN", { label: order.table_label })
              : (order.customer_name ?? t(pickup ? "orders.pickupBadge" : "dash.billsToGo"))}
          </strong>
          <span className="tt-order-code">{boardOrderCode(order)}</span>
        </div>
        <div className="tt-row">
          <TicketWait createdAt={order.created_at} placedAt={placedAt} warnMinutes={warnMinutes} lateMinutes={lateMinutes} />
          <span className="tt-order-flags">
            {/* Whoever hands the order over has to see that it is unpaid before
                letting go of it. A general-QR order that chose to pay at the
                till arrives here like any other, and without this the food
                leaves with nobody having collected. */}
            {/* On an account it is owed, but not here: nobody collects it
                at the pass, so it does not say "unpaid". */}
            {pickup && (
              <span className="tt-status-badge tt-pickup-badge">{t("orders.pickupBadge")}</span>
            )}
            {money && !money.paid && (
              <span className={`tt-status-badge ${money.account_id ? "tt-account-badge" : "tt-unpaid-badge"}`}>
                {t(money.account_id ? "orders.onAccount" : "orders.notPaid")}
              </span>
            )}
            <span
              className="tt-status-badge"
              style={{ color: meta.color, background: `${meta.color}1a` }}
            >
              {t(meta.labelKey)}
            </span>
          </span>
        </div>
      </div>

      {pickup && (pickup.ref || pickup.promisedAt) && (
        <div className="tt-order-pickup tt-text-12">
          {pickup.ref && <strong className="tt-order-code">{pickup.ref}</strong>}
          {pickup.promisedAt && (
            <span className="tt-muted">
              {t("orders.pickupDue", {
                time: new Date(pickup.promisedAt).toLocaleTimeString(dateLocale(locale), { hour: "2-digit", minute: "2-digit", timeZone }),
              })}
            </span>
          )}
        </div>
      )}

      <div className="tt-order-items">
        {lines.map((item, i) => (
          <div key={i} className="tt-text-13 tt-mb-1">
            <span className="tt-muted">{item.qty}× </span>
            {item.emoji} {item.name}
            {modsOf(item) && (
              <span className="tt-muted tt-text-11">
                {" "}
                (
                {modsOf(item)}
                )
              </span>
            )}
            <OrderLineAdditions item={item} />
            {item.notes && (
              <div className="tt-accent tt-subline tt-text-11 tt-italic">
                ↳ {item.notes}
              </div>
            )}
          </div>
        ))}
        {order.note && (
          <div className="tt-order-note tt-accent tt-text-12 tt-italic tt-mt-2">
            <OrderNoteIcon size={14} aria-hidden />
            <span>{order.note}</span>
          </div>
        )}
        {/* Which stations have finished, when more than one makes this order. */}
        {partOfMany && (order.stations_ready?.length ?? 0) > 0 && (
          <div className="tt-order-stations">
            {stations.map(s => (
              <span key={s} className={stationDone(order, s) ? "tt-order-station-done" : "tt-muted"}>
                {t(`stations.${s}`)}: {stationDone(order, s) ? t("stations.done") : t("stations.making")}
              </span>
            ))}
          </div>
        )}
      </div>

      {/* The buttons drop below the total when the card is too narrow to hold
          both — see .tt-order-actions. Squeezed in place they wrapped their own
          labels and the last one hung off the edge of the card. */}
      <div className="tt-order-foot">
        {money && <strong className="tt-accent">{formatMoney(money.total, money.currency ?? currency)}</strong>}
        <div className="tt-order-actions">
          {/* Sending a ticket back a stage — a plate returned, a mis-tap. Only
              earlier stages appear: forward is what the main button does, and
              offering both here would make the obvious action ambiguous. */}
          {moveBack.length > 0 && (
            <div className="tt-move" ref={moveRef}>
              <button
                className="tt-iconbtn"
                aria-haspopup="menu"
                aria-expanded={moveOpen}
                title={t("orders.moveBack")}
                onClick={e => {
                  e.stopPropagation();
                  setMoveOpen(o => !o);
                }}
              >
                <MoveToIcon size={16} />
              </button>
              {moveOpen && (
                <div className="tt-move-menu" role="menu">
                  {moveBack.map(status => (
                    <button
                      key={status}
                      role="menuitem"
                      className="tt-move-item"
                      onClick={e => {
                        e.stopPropagation();
                        setMoveOpen(false);
                        onAdvance(order.id, status);
                      }}
                    >
                      {t("orders.moveTo", { status: t(STATUS_META[status].labelKey) })}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          {cancellable && onCancel && money && (
            <button
              className="tt-btn tt-btn-ghost tt-btn-sm"
              onClick={e => {
                e.stopPropagation();
                onCancel(money);
              }}
            >
              {t("common.cancel")}
            </button>
          )}
          {stationTurn ? (
            stationDone(order, station!) ? (
              <span className="tt-muted tt-text-13 tt-weight-600">
                {t("stations.waiting")}
              </span>
            ) : (
              <button
                className="tt-btn tt-btn-success tt-btn-sm"
                onClick={e => {
                  e.stopPropagation();
                  onStationReady?.(order.id, station!);
                }}
              >
                {t("orders.markReady")}
              </button>
            )
          ) : action && canAdvance ? (
            <button
              className={`tt-btn ${action.variant} tt-btn-sm`}
              onClick={e => {
                e.stopPropagation();
                onAdvance(order.id, action.to);
              }}
            >
              {t(action.labelKey)}
            </button>
          ) : pickup && order.status === "ready" ? (
            <span className="tt-muted tt-text-13 tt-weight-600">{t("orders.pickupAtCounter")}</span>
          ) : order.status === "cancelled" ? (
            <span className="tt-muted tt-text-13 tt-weight-700">
              {t("orders.cancelledLabel")}
              {money?.stripe_refund_id ? t("orders.refunded") : ""}
            </span>
          ) : (
            // No stage button does not mean ready: a waiter cannot advance food still cooking.
            <span className="tt-text-13 tt-weight-700" style={{ color: meta.color }}>
              {t(meta.labelKey)}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
