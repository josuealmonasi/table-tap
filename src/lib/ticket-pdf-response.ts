// SERVER-ONLY. The 80 mm ticket, built in one place for every way it leaves:
// the staff's reprint (`/api/orders/print`), the diner's own print and email
// (`/api/receipt`) and the till's email (`pos-receipt.ts`). One builder, so
// the papers and the attachments cannot drift apart.
import { NextResponse, type NextRequest } from "next/server";
import { receiptFacturaUrl } from "@/lib/receipt-factura";
import { receiptModel } from "@/lib/receipt";
import { ticketPdf } from "@/lib/ticket-pdf";
import { ticketPlace, ticketText } from "@/lib/ticket-place";
import type { TicketPlace } from "@/lib/ticket-pdf";
import { ticketLoyalty } from "@/lib/ticket-loyalty";
import { ticketTaker } from "@/lib/order-taker";
import type { ReceiptSource } from "@/lib/receipt-source";
import type { createAdminClient } from "@/lib/supabase/admin";

type T = (key: string, vars?: Record<string, string | number>) => string;
type Db = ReturnType<typeof createAdminClient>;
export interface TicketWhere { name: string; timeZone: string; locale: string }

/** The production domain Vercel configured, never a Host header a client could choose. */
export function ticketSite(fallback?: string): string {
  if (process.env.VERCEL_PROJECT_PRODUCTION_URL) return `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`;
  return process.env.NEXT_PUBLIC_SITE_URL ?? fallback ?? "http://localhost:3000";
}

/** The ticket's bytes and the file name it travels under. */
export async function ticketPdfFile(
  db: Db, restaurantId: string, source: ReceiptSource, where: TicketWhere, t: T, site: string,
  /** Already read for the email's header: read once, not twice. */
  place?: TicketPlace,
  printedAt?: Date,
  paid = true,
): Promise<{ filename: string; content: Buffer }> {
  const model = receiptModel(source.orders, where, t, source.payment, printedAt);
  const firstOrder = source.payment ? null : source.orders[0]?.id;
  // Its QR opens this sale for the staff (owner's choice, 2026-11-11).
  const qrUrl = new URL(firstOrder ? `/dashboard/bills?order=${firstOrder}` : "/dashboard/bills", site).toString();
  // The visit card presented before paying, as this payment left it.
  const taker = source.payment ? null : await ticketTaker(db, restaurantId, source.orders).catch(() => null);
  const issuer = place ?? await ticketPlace(db, restaurantId, t);
  const url = paid ? receiptFacturaUrl(source, site, issuer.facturaRequests) : undefined;
  const pdf = await ticketPdf(model, issuer, ticketText(t),
    ticketLoyalty(source, t), qrUrl, undefined, taker, url ? { label: t("factura.title"), url } : undefined);
  return { filename: `ticket-${model.code}.pdf`, content: Buffer.from(pdf) };
}

export async function ticketPdfResponse(
  req: NextRequest, db: Db, restaurantId: string, source: ReceiptSource, where: TicketWhere, t: T, paid = true,
): Promise<NextResponse> {
  const file = await ticketPdfFile(db, restaurantId, source, where, t, ticketSite(req.nextUrl.origin), undefined, undefined, paid);
  return new NextResponse(new Uint8Array(file.content), { headers: {
    "content-type": "application/pdf",
    "content-disposition": `inline; filename="${file.filename}"`,
    "cache-control": "no-store",
    // The copy this PDF printed, so a second one in the same dialog stays it.
    ...(source.version ? { "x-receipt-version": encodeURIComponent(JSON.stringify(source.version)) } : {}),
  } });
}
