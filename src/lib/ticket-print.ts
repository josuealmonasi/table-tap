import type { ReceiptVersion } from "@/lib/receipt";

/** Whose ticket: a whole order, or one payment of a split bill. */
export interface TicketTarget {
  orderId?: string;
  paymentId?: string;
  /** The copy an earlier print issued, so a second print in one dialog matches it. */
  version?: ReceiptVersion;
}

export interface TicketPdf {
  blob: Blob;
  /** The copy this PDF printed, when the server named one. */
  version: ReceiptVersion | null;
}

/**
 * The customer's ticket as the 80 mm PDF (`ticket-pdf.ts`): the one printed
 * ticket, with the restaurant's legal data, the visit card and the order's QR.
 * Every staff print asks for this rather than the email's HTML, which on
 * paper looked like an email (owner, 2026-12-04).
 */
export async function fetchTicketPdf(target: TicketTarget): Promise<TicketPdf> {
  const res = await fetch("/api/orders/print", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...target, to: "receipt", format: "pdf" }),
  });
  if (!res.ok || res.headers.get("content-type") !== "application/pdf") throw new Error("No ticket");
  const header = res.headers.get("x-receipt-version");
  let version: ReceiptVersion | null = null;
  try { version = header ? JSON.parse(decodeURIComponent(header)) as ReceiptVersion : null; } catch { version = null; }
  return { blob: await res.blob(), version };
}

/**
 * Show the ticket PDF in the window opened during the tap. The viewer has its
 * own print and save buttons.
 *
 * Never `popup.print()` from here: a window this page opened shares its event
 * loop, so the print dialog froze the page behind it — and when the small
 * ticket window sat behind the browser, the diner saw "Preparando recibo…"
 * forever (owner, 2026-12-04). Nor a frame inside the page: the policy
 * refuses every frame (`frame-src 'none'`).
 */
export function showPdf(popup: Window, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  popup.location.href = url;
  popup.focus();
  // Long enough for the viewer to have read it; the window keeps its copy.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
