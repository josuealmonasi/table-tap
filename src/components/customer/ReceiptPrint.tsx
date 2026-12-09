"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import type { ReceiptVersion } from "@/lib/receipt";
import { useT } from "@/lib/i18n/context";
import { showPdf } from "@/lib/ticket-print";
import { requestReceipt } from "@/lib/receipt-request";

interface ReceiptPrintProps {
  orderIds?: string[]; paymentId?: string; disabled: boolean;
  issued?: RefObject<{ version?: ReceiptVersion }>;
}

export default function ReceiptPrint({ orderIds = [], paymentId, disabled, issued }: ReceiptPrintProps) {
  const t = useT();
  const target = paymentId ?? orderIds.join(",");
  const ownVersion = useRef<{ target: string; version?: ReceiptVersion }>({ target });
  if (ownVersion.current.target !== target) ownVersion.current = { target };
  const copy = issued ?? ownVersion;
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState("");
  const request = useRef<{ controller: AbortController; popup: Window } | null>(null);
  useEffect(() => () => { request.current?.controller.abort(); request.current?.popup.close(); }, []);

  async function print(): Promise<void> {
    if (request.current) return;
    setError("");
    // Open during the click: opening after the read is blocked on phones.
    const popup = window.open("", "_blank", "width=380,height=640");
    if (!popup) { setError(t("receiptPrint.blocked")); return; }
    popup.opener = null;
    const controller = new AbortController();
    request.current = { controller, popup };
    setBusy(true);
    const issuedCopy = copy.current;
    try {
      // A card payment Stripe has not confirmed yet is waited out, not refused.
      const answer = await requestReceipt(
        { orderIds, paymentId, delivery: "print", format: "pdf", version: issuedCopy.version },
        { signal: controller.signal, onSettling: () => setConfirming(true) },
      );
      const data = answer.data;
      if (controller.signal.aborted || popup.closed) return;
      if (answer.stillSettling) { popup.close(); setError(t("receipt.stillConfirming")); return; }
      if (!answer.ok || !answer.pdf) throw new Error("Could not read receipt");
      // Reprint the copy that opened, rather than silently adding a later loss.
      if (data.version) issuedCopy.version = data.version as ReceiptVersion;
      // The 80 mm ticket, in the viewer: its own print and save buttons. Never
      // popup.print() from this page — the dialog froze it (owner, 2026-12-04).
      showPdf(popup, answer.pdf);
    } catch {
      popup.close();
      if (!controller.signal.aborted) setError(t("receiptPrint.failed"));
    } finally {
      request.current = null;
      if (!controller.signal.aborted) { setBusy(false); setConfirming(false); }
    }
  }

  return <>
    <button type="button" className="tt-btn tt-btn-secondary" style={{ width: "100%", marginTop: "var(--tt-space-2)" }}
      disabled={disabled || busy} onClick={() => void print()}>{t(confirming ? "receipt.confirming" : busy ? "receiptPrint.loading" : "receiptPrint.action")}</button>
    <p className="tt-muted" style={{ fontSize: 13 }}>{t("receiptPrint.hint")}</p>
    {error && <p className="tt-receipt-error" role="alert">{error}</p>}
  </>;
}
