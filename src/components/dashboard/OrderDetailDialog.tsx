"use client";

import type { ReceiptVersion } from "@/lib/receipt";
import { useRef, useState } from "react";
import { Modal } from "@/components/ui/Modal";
import { useLocale, useT } from "@/lib/i18n/context";
import { useToast } from "@/components/ui/Toast";
import { reserveReceiptPopup } from "@/lib/receipt-popup";
import { fetchTicketPdf } from "@/lib/ticket-print";
import { formatMoney, dateLocale } from "@/lib/format";
import { boardOrderCode, hasOrderMoney, type BoardOrder } from "@/lib/kitchen-ticket";
import { statusMeta } from "@/lib/order-status";
import { itemSalePrice } from "@/lib/pricing";
import { modifierEntries } from "@/lib/modifiers";
import OrderLineAdditions from "./OrderLineAdditions";
import { CloseIcon } from "@/components/ui/icons";
import { SEP } from "@/lib/separator";

/**
 * The whole order, for whoever is cooking it.
 *
 * The board's card is a summary — it has to fit a column and stay scannable
 * across a busy service. When the pass needs the detail (which options, whose
 * allergy note, and what the floor may collect) they open the card, and it is
 * all here without anyone hunting for a screen. Money stays with the floor.
 *
 * Read-only on purpose, with one exception: it prints. The buttons that MOVE an
 * order live on the card, where the kitchen's hands already are — but paper is
 * wanted from wherever the order is being looked at, and that is here, from the
 * board and from the history alike.
 */
export default function OrderDetailDialog({
  order,
  currency: menuCurrency,
  open,
  onClose,
}: {
  order: BoardOrder;
  currency: string;
  open: boolean;
  onClose: () => void;
}) {
  const money = hasOrderMoney(order) ? order : null;
  const currency = money?.currency ?? menuCurrency;
  const t = useT();
  const { locale } = useLocale();
  const toast = useToast();
  const [busy, setBusy] = useState<"kitchen" | "receipt" | null>(null);
  const issued = useRef<{ orderId: string; version?: ReceiptVersion }>({ orderId: order.id });
  if (issued.current.orderId !== order.id) issued.current = { orderId: order.id };
  const placed = new Date(order.created_at);

  /**
   * Ask for paper.
   *
   * The kitchen's copy goes to the printer the restaurant configured; the
   * customer's goes through this browser, because it is the person asking who
   * is standing next to the printer that should produce it.
   */
  async function print(to: "kitchen" | "receipt"): Promise<void> {
    if (busy || (to === "receipt" && !money)) return;
    if (to === "receipt") return printTicket();
    setBusy(to);
    try {
      const res = await fetch("/api/orders/print", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orderId: order.id, to }),
      });
      const data = (await res.json().catch(() => ({}))) as { queued?: boolean; error?: string };
      if (!res.ok) {
        toast(data.error ?? t("done.networkError"), "error");
        return;
      }
      if (data.queued === true) toast(t("orders.sentToKitchen"));
      else toast(t("orders.kitchenCopyNotQueued"), "error");
    } catch {
      toast(t("done.networkError"), "error");
    } finally {
      setBusy(null);
    }
  }

  /**
   * The customer's 80 mm ticket (legal data, visit card, the order's QR) in a
   * window opened during the click, so a pop-up blocker lets it through. The
   * viewer prints or saves it; the email's HTML never goes on paper here.
   */
  async function printTicket(): Promise<void> {
    const paper = reserveReceiptPopup(reason => {
      // A blocked pop-up must not look like a printed ticket.
      toast(t(reason === "blocked" ? "pos.printBlocked" : "receiptPrint.failed"), "error");
    });
    setBusy("receipt");
    const copy = issued.current;
    try {
      const ticket = await fetchTicketPdf({ orderId: order.id, version: copy.version });
      // Keep the version this print issued, even if another return completes
      // before the person asks for a second copy in this dialog.
      if (issued.current === copy && ticket.version) copy.version = ticket.version;
      paper.printPdf(ticket.blob);
    } catch {
      toast(t("receiptPrint.failed"), "error");
    } finally {
      paper.close();
      setBusy(null);
    }
  }

  return (
    <Modal open={open} onClose={onClose} maxWidth={460} label={boardOrderCode(order)}>
      <div className="tt-row" style={{ alignItems: "baseline", gap: "var(--tt-space-3)" }}>
        <h3 className="tt-serif" style={{ margin: 0 }}>
          {order.table_label
            ? t("dash.tableN", { label: order.table_label })
            : t("dash.billsToGo")}
        </h3>
        <span className="tt-order-code" style={{ marginLeft: "auto" }}>
          {boardOrderCode(order)}
        </span>
        <button
          type="button"
          className="tt-icon-round"
          aria-label={t("menu.close")}
          onClick={onClose}
        >
          <CloseIcon size={16} weight="bold" />
        </button>
      </div>
      <p className="tt-muted" style={{ fontSize: 13, margin: "var(--tt-space-1) 0 var(--tt-space-4)" }}>
        {placed.toLocaleTimeString(dateLocale(locale), { hour: "2-digit", minute: "2-digit" })}
        {SEP}
        {t(statusMeta(order.status).labelKey)}
      </p>

      {order.items.map((item, i) => (
        <div key={i} className="tt-order-detail-line">
          <div style={{ flex: 1, minWidth: 0 }}>
            <strong>
              {item.qty}× {item.emoji} {item.name}
            </strong>
            {modifierEntries(item.mods).map(([group, choice]) => (
              <div key={group} className="tt-muted tt-subline" style={{ fontSize: 12 }}>
                {group}: {choice}
              </div>
            ))}
            <OrderLineAdditions item={item} />
            {/* The line the kitchen most needs to read, so it keeps the accent. */}
            {item.notes && (
              <div className="tt-accent tt-subline" style={{ fontSize: 12, fontStyle: "italic" }}>
                ↳ {item.notes}
              </div>
            )}
          </div>
          {/* What this line put on the bill: the price it was ordered at,
              extras included. The list price would make the lines add up to
              more than the total the floor can see at the bottom. */}
          {money && "price" in item && <span className="tt-muted" style={{ flex: "none" }}>
            {formatMoney(
              (itemSalePrice(item.price, item.discountPct) +
                (item.extras?.reduce((sum, e) => sum + e.price, 0) ?? 0)) *
                item.qty,
              currency,
            )}
          </span>}
        </div>
      ))}

      {order.note && (
        <p className="tt-accent" style={{ fontSize: 13, fontStyle: "italic", marginTop: "var(--tt-space-3)" }}>
          📝 {order.note}
        </p>
      )}

      {/* A promotion applied to this order stays with it: the ticket is the
          record of what was charged and why, and a total that is smaller than
          the dishes above it with nothing to explain the gap is the question
          somebody asks weeks later with no way to answer it. */}
      {money && Number(money.discount ?? 0) > 0 && (
        <>
          <div className="tt-row" style={{ marginTop: "var(--tt-space-4)", fontSize: 14 }}>
            <span className="tt-muted">{t("totals.subtotal")}</span>
            <span className="tt-muted">
              {formatMoney(Number(money.total) + Number(money.discount), currency)}
            </span>
          </div>
          <div className="tt-row" style={{ marginTop: "var(--tt-space-1)", fontSize: 14 }}>
            <span className="tt-save">
              {money.coupon_code
                ? t("totals.discountCode", { code: money.coupon_code })
                : t("totals.discount")}
            </span>
            <span className="tt-save">
              −{formatMoney(Number(money.discount), currency)}
            </span>
          </div>
        </>
      )}

      {money && <div className="tt-row tt-total" style={{ marginTop: "var(--tt-space-4)" }}>
        <span>{t("totals.total")}</span>
        <span>{formatMoney(money.total, currency)}</span>
      </div>}

      {/* Whatever column it is in, and however long ago it was served. */}
      <div className="tt-order-print">
        <button
          type="button"
          className="tt-btn"
          disabled={busy !== null}
          onClick={() => void print("kitchen")}
        >
          {busy === "kitchen" ? t("common.saving") : t("orders.printKitchen")}
        </button>
        {money && <button
          type="button"
          className="tt-btn"
          disabled={busy !== null}
          onClick={() => void print("receipt")}
        >
          {busy === "receipt" ? t("common.saving") : t("orders.printReceipt")}
        </button>}
      </div>
    </Modal>
  );
}
