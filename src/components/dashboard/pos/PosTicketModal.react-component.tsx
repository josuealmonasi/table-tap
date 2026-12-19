"use client";

import { useT } from "@/lib/i18n/context";
import { formatMoney } from "@/lib/format";
import { CheckIcon } from "@/components/ui/icons.react-component";
import { Modal } from "@/components/ui/Modal.react-component";
import { useToast } from "@/components/ui/Toast.react-component";
import { reserveReceiptPopup } from "@/lib/receipt-popup";
import { fetchTicketPdf } from "@/lib/ticket-print";

export interface PosTicket {
  code: string;
  total: number;
  /** Nothing to make: it went in their hand, not on the pass. */
  handedOver: boolean;
  /** Kept on this device until it can be sent: no connection, or held by the answer. */
  offline?: boolean;
  /** Kept on the device although the server answered: no "no connection". */
  answered?: boolean;
  /** The ticket the till did not print (paperless), for a customer who asks for it. */
  receiptHtml?: string;
  /** A one-sale email may have been lost; offer its printable ticket. */
  emailRequested?: boolean;
  /** The sale, when it was paid now: what "Sellar tarjeta" stamps against. */
  orderId?: string;
}

interface PosTicketModalProps {
  ticket: PosTicket | null;
  currency: string;
  /** The restaurant's name: the printed window's title. */
  title: string;
  onClose: () => void;
}

/**
 * Charged. Shown over the till rather than instead of it — the menu is still
 * there, and the next customer is already at the counter.
 *
 * A dialog rather than a screen: `.tt-detail-overlay` is a full-bleed sheet
 * below 1025px, which is right for choosing modifiers and wrong for four lines
 * of confirmation — on a phone it read as being taken somewhere, with the till
 * gone and most of the page empty.
 */
export default function PosTicketModal({
  ticket,
  currency,
  title,
  onClose,
}: PosTicketModalProps) {
  const t = useT();
  const toast = useToast();
  // Opened inside the click, so the browser lets the window through.
  // A recorded sale prints as the 80 mm ticket; a sale still held on this
  // device has only its local HTML until it reaches the server.
  async function printTicket(current: PosTicket): Promise<void> {
    const paper = reserveReceiptPopup(reason => {
      toast(t(reason === "blocked" ? "pos.printBlocked" : "pos.printFailed"), "error");
    });
    if (current.orderId && !current.offline) {
      try { paper.printPdf((await fetchTicketPdf({ orderId: current.orderId })).blob); return; }
      catch { /* The HTML ticket is better than none. */ }
    }
    if (current.receiptHtml) paper.print(current.receiptHtml, title);
    else paper.close();
  }
  return (
    <Modal
      open={Boolean(ticket)}
      onClose={onClose}
      maxWidth={360}
      label={t("pos.charged")}
    >
      {ticket && (
        <div className="tt-pos-ticket-body">
          <span className="tt-pos-ticket-mark" aria-hidden="true">
            <CheckIcon size={26} weight="bold" />
          </span>
          <p className="tt-pos-ticket-said">{t("pos.charged")}</p>
          <p className="tt-pos-code">{ticket.code}</p>
          <p className="tt-pos-ticket-total">{formatMoney(ticket.total, currency)}</p>
          {/* Telling a cashier to call somebody who is still standing there
              with their drink in their hand is the screen not knowing what
              just happened. */}
          <p className="tt-muted tt-pos-ticket-hint">
            {ticket.offline ? t(ticket.answered ? "pos.heldAnswered" : "pos.offlineHeld") : ticket.handedOver ? t("pos.handedOver") : t("pos.calledOut")}
          </p>
          {ticket.emailRequested && <p className="tt-muted">{t("pos.heldEmailPrint")}</p>}
          {ticket.receiptHtml && (
            <button type="button" className="tt-btn tt-btn-ghost" onClick={() => void printTicket(ticket)}>
              {t("orders.printReceipt")}
            </button>
          )}
          <button type="button" className="tt-btn tt-btn-primary" onClick={onClose}>
            {t("pos.newSale")}
          </button>
        </div>
      )}
    </Modal>
  );
}
