"use client";

import { useState } from "react";
import { formatMoney, dateLocale } from "@/lib/format";
import { orderCode, type Order } from "@/lib/types";
import { statusMeta, stillOpen } from "@/lib/order-status";
import { useOrderHistory } from "@/hooks/useOrderHistory";
import { useLocale, useT } from "@/lib/i18n/context";
import { LogRowsSkeleton } from "@/components/ui/DashSkeletons.react-component";
import { SearchIcon } from "@/components/ui/icons.react-component";
import DisputeHistoryLines from "./disputes/DisputeHistory.react-component";
import { disputableOrders, useDisputeHistory } from "@/hooks/useDisputeHistory";
import OrderReturn from "./OrderReturn.react-component";
import OrderDetailDialog from "./OrderDetailDialog.react-component";
import { SEP } from "@/lib/separator";
import { ambiguousCodes } from "@/lib/order-code";
import AmbiguousCodeNotice from "./AmbiguousCodeNotice.react-component";
import { outcomeKey, usePickupOutcomes } from "@/hooks/usePickupOutcomes";

/** What was on the order, short enough to sit on one line. */
function summarise(order: Order): string {
  return (order.items ?? [])
    .map(i => `${i.qty}× ${i.name}`)
    .join(SEP);
}

/**
 * Orders the restaurant has finished with: searchable, ten at a time.
 *
 * A list rather than the cards the live board uses, because these are browsed
 * and looked up, not worked — and as a grid of cards it had grown to a wall
 * nobody could find anything in. Searching by the code on the ticket is the
 * way anyone actually looks for one of these.
 */
export default function OrderHistory({
  restaurantId,
  currency,
  canReturn = false,
  closedOnBoard = "",
}: {
  restaurantId: string;
  currency: string;
  canReturn?: boolean;
  /** Changes when the live board sees an order close; history re-reads then. */
  closedOnBoard?: string;
}) {
  const t = useT();
  const { locale } = useLocale();
  const { orders, loading, error, retry, page, pages, total, setPage, query, setQuery } =
    useOrderHistory(restaurantId, closedOnBoard);
  const [open, setOpen] = useState<Order | null>(null);
  // An old four-character code can name two orders: list them, never pick one.
  const ambiguous = new Set(ambiguousCodes(query, orders.map(o => o.id)));
  const choices = orders
    .filter(o => ambiguous.has(orderCode(o.id)))
    .map(o => ({ key: o.id, code: orderCode(o.id), where: o.table_label ? t("dash.tableN", { label: o.table_label }) : o.customer_name ?? null }));
  // Handoff, no-show and refund live in order_pickups, read through the server.
  const pickups = usePickupOutcomes(loading ? [] : orders.filter(o => o.fulfilment === "pickup").map(o => o.id));
  const disputes = useDisputeHistory(restaurantId, canReturn && !loading ? disputableOrders(orders) : []);

  return (
    <div className="tt-section">
      <div className="tt-section-head">
        <h3 className="tt-serif tt-m-0">
          {t("orders.history")}
        </h3>
        {(!error || orders.length > 0) && <span className="tt-muted tt-text-12">
          {/* "1 pedidos" is the kind of thing that makes an app feel unfinished. */}
          {total === 1 ? t("orders.historyCountOne") : t("orders.historyCount", { total })}
        </span>}
      </div>

      <div className="tt-bill-search">
        <SearchIcon size={15} weight="bold" />
        <input
          className="tt-input"
          value={query}
          placeholder={t("orders.historySearch")}
          aria-label={t("orders.historySearch")}
          onChange={e => setQuery(e.target.value)}
        />
      </div>

      {error && (
        <div role="alert">
          <p>{t("done.networkError")}</p>
          <button type="button" className="tt-btn tt-btn-ghost tt-btn-sm" onClick={retry}>
            {t("settle.retry")}
          </button>
        </div>
      )}
      {loading && <LogRowsSkeleton rows={6} />}
      {!loading && disputes.error && <p role="alert" className="tt-field-error">{t("disputes.unavailable")}</p>}

      {!loading && !error && orders.length === 0 && (
        <p className="tt-muted tt-text-13 tt-m-0 tt-mt-3">
          {query ? t("orders.historyNoMatch", { query }) : t("orders.noPast")}
        </p>
      )}

      {!loading && !error && (
        <AmbiguousCodeNotice choices={choices} onPick={id => setOpen(orders.find(o => o.id === id) ?? null)} />
      )}

      {!loading &&
        orders.map(order => (
          <div key={order.id} className="tt-hist-entry">
          <button
            type="button"
            className="tt-log-row tt-hist-row"
            onClick={() => setOpen(order)}
          >
            <span className="tt-log-text">
              <span className="tt-log-line">
                {/* The same name and colour the board gives this stage —
                    two screens must not disagree about what an order is. */}
                <span
                  className="tt-hist-tag"
                  style={{ color: statusMeta(order.status).color }}
                >
                  {t(statusMeta(order.status).labelKey)}
                </span>
                <span>
                  <strong>{orderCode(order.id)}</strong>
                  {order.table_label && `${SEP}${t("dash.tableN", { label: order.table_label })}`}
                  {order.fulfilment === "pickup" && `${SEP}${t("orders.pickupBadge")}`}
                  {outcomeKey(pickups.get(order.id)) && `${SEP}${t(outcomeKey(pickups.get(order.id))!)}`}
                </span>
              </span>
              <span className="tt-log-detail">
                {/* Only a code search reaches these: say so, or an order still
                    being eaten reads as one that was closed. On the detail
                    line, which wraps, so the status line never gets squeezed. */}
                {stillOpen(order.status) && <><strong>{t("orders.historyStillOpen")}</strong>{SEP}</>}
                {summarise(order)}
              </span>
            </span>
            <span className="tt-hist-right">
              <strong>{formatMoney(order.total, order.currency ?? currency)}</strong>
              {/* A promotion that was applied stays visible in the list, so a
                  discounted night can be found without opening every ticket. */}
              {Number(order.discount ?? 0) > 0 && (
                <span className="tt-save tt-text-12">
                  −{formatMoney(Number(order.discount), order.currency ?? currency)}
                </span>
              )}
              <span className="tt-log-when">
                {new Date(order.created_at).toLocaleString(dateLocale(locale), {
                  day: "2-digit",
                  month: "short",
                  hour: "2-digit",
                  minute: "2-digit",
                })}
              </span>
            </span>
          </button>
          {canReturn && <DisputeHistoryLines disputes={disputes.data?.[order.id] ?? []} />}
          {canReturn && <OrderReturn order={order} onPrepared={retry} />}
          </div>
        ))}

      {pages > 1 && (
        <div className="tt-log-pager">
          <button
            className="tt-btn tt-btn-ghost tt-btn-sm"
            disabled={loading || page <= 1}
            onClick={() => setPage(page - 1)}
          >
            {t("dash.newer")}
          </button>
          <span className="tt-muted tt-text-13">
            {t("dash.pageOf", { page, pages })}
          </span>
          <button
            className="tt-btn tt-btn-ghost tt-btn-sm"
            disabled={loading || page >= pages}
            onClick={() => setPage(page + 1)}
          >
            {t("dash.older")}
          </button>
        </div>
      )}

      {open && (
        <OrderDetailDialog
          order={open}
          currency={open.currency ?? currency}
          open={Boolean(open)}
          onClose={() => setOpen(null)}
        />
      )}
    </div>
  );
}
