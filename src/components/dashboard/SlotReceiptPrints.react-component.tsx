"use client";

import { useState, type JSX } from "react";
import type { CollectedSlotReceipt } from "@/hooks/useStaffSlotReceipts";
import { useT } from "@/lib/i18n/context";
import { useToast } from "@/components/ui/Toast.react-component";
import { formatMoney } from "@/lib/format";
import { fetchTicketPdf, showPdf } from "@/lib/ticket-print";

interface Props { receipts: CollectedSlotReceipt[] }

/** A part's paper names its payment; an order id would print the whole bill. */
export default function SlotReceiptPrints({ receipts }: Props): JSX.Element | null {
  const t = useT();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  async function print(paymentId: string): Promise<void> {
    if (busy) return;
    // Open during the tap so phones do not block the window after the fetch.
    const popup = window.open("", "_blank", "width=380,height=640");
    if (!popup) { toast(t("pos.printBlocked"), "error"); return; }
    setBusy(true);
    try {
      // The part's own 80 mm ticket, in the viewer: never popup.print() from
      // this page, whose event loop the dialog would freeze (2026-12-04).
      showPdf(popup, (await fetchTicketPdf({ paymentId })).blob);
    } catch (error) {
      popup.close();
      toast(error instanceof Error ? error.message : t("done.networkError"), "error");
    } finally { setBusy(false); }
  }
  if (!receipts.length) return null;
  return <div className="tt-bill-actions">
    {receipts.map(receipt => <button key={receipt.paymentId} type="button" className="tt-btn tt-btn-ghost"
      data-slot-receipt-print disabled={busy} onClick={() => void print(receipt.paymentId)}>
      {t("slots.printPart")}&nbsp;·&nbsp;{formatMoney(receipt.amountCents / 100, receipt.currency)}
    </button>)}
  </div>;
}
