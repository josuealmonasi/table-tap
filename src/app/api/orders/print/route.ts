import { NextRequest, NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { isRoomLimited } from "@/lib/rate-limit";
import { jsonBody } from "@/lib/json-body";
import { actingStaff, actingFrontOfHouse } from "@/lib/api-guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { buildReceipt, type ReceiptVersion } from "@/lib/receipt";
import { receiptFacturaUrl } from "@/lib/receipt-factura";
import { ticketSite, ticketPdfResponse } from "@/lib/ticket-pdf-response";
import { readOrderReceipt, readSlotReceipt, ReceiptReadError, type ReceiptSource } from "@/lib/receipt-source";
import { DEFAULT_TIME_ZONE } from "@/lib/open-menus";
import { DEFAULT_LOCALE, messagesFor, translate } from "@/lib/i18n";
import { getLocale } from "@/lib/i18n/server";

export const runtime = "nodejs";

/**
 * Printing an order that already exists.
 *
 * Two different pieces of paper, asked for from the same dialog:
 *
 *   `kitchen` — put it back on the kitchen printer. For a ticket that jammed,
 *   or one the pass never saw because the printer was off when it was placed.
 *   Works whatever column the order is in, and works from the history: an
 *   order that is finished can still need a copy.
 *
 *   `receipt` — the customer's ticket, handed back to the browser to print.
 *   The same document the till prints and the same one an email carries, so a
 *   reprint cannot say something different from the original.
 *
 * Any of the team may ask for kitchen paper. Only the floor may ask for a
 * receipt: the kitchen has preparation facts, never what the customer paid.
 */
export async function POST(req: NextRequest) {
  const actor = await actingStaff();
  if (!actor) return await apiError("apiErr.forbidden", 403);

  const body = await jsonBody<{
    orderId?: string;
    paymentId?: string;
    version?: ReceiptVersion;
    to?: "kitchen" | "receipt";
    /** "pdf": the 80 mm ticket instead of the HTML receipt. */
    format?: "html" | "pdf";
  }>(req);
  if (!body) return await apiError("apiErr.invalidRequest", 400);
  const { orderId, paymentId, version, to } = body;
  if ((to !== "kitchen" && to !== "receipt") || Boolean(orderId) === Boolean(paymentId)
    || (orderId !== undefined && typeof orderId !== "string") || (paymentId !== undefined && typeof paymentId !== "string")
    || (to === "kitchen" && !orderId)) {
    return await apiError("apiErr.invalidRequest", 400);
  }

  if (to === "receipt" && !(await actingFrontOfHouse())) {
    return await apiError("apiErr.forbidden", 403);
  }

  const db = createAdminClient();
  // Scoped to the caller's own restaurant, so an id from anywhere else is
  // simply not found.
  const { data: order, error: orderError } = orderId ? await db
    .from("orders")
    .select(
      "id, restaurant_id, items, subtotal, discount, service_fee, tip, total, currency, table_label, created_at, pay_method, paid, status",
    )
    .eq(actor.role === "kitchen" ? "kitchen_ticket_id" : "id", orderId)
    .eq("restaurant_id", actor.restaurantId)
    .maybeSingle() : { data: null, error: null };
  if (orderError) return await apiError("apiErr.generic", 503);
  if (orderId && !order) return await apiError("apiErr.orderNotFound", 404);

  if (to === "kitchen") {
    const { data: queued, error } = await db.rpc("rearm_kitchen_print_v2", {
      p_restaurant: actor.restaurantId, p_order: order!.id,
    });
    if (error) return await apiError("apiErr.generic", 500);
    if (queued === null) return await apiError("apiErr.noPrinter", 409);
    return NextResponse.json({ queued });
  }

  let source: ReceiptSource;
  try {
    source = paymentId ? await readSlotReceipt(db, paymentId, actor.restaurantId, version)
      : await readOrderReceipt(db, [order!.id], false, undefined, version);
  } catch (error) {
    return await apiError("apiErr.generic", error instanceof ReceiptReadError ? error.status : 503);
  }

  const { data: place } = await db
    .from("restaurants")
    .select("name, timezone, factura_requests_enabled")
    .eq("id", actor.restaurantId)
    .maybeSingle();

  const locale = await getLocale();
  const messages = messagesFor(locale ?? DEFAULT_LOCALE);
  const t = (key: string, vars?: Record<string, string | number>) => translate(messages, key, vars);
  const where = {
    name: place?.name ?? "TableTap",
    timeZone: (place?.timezone as string | null) ?? DEFAULT_TIME_ZONE,
    locale: locale === "en" ? "en-US" : "es-MX",
  };
  const paid = Boolean(source.payment || (order?.paid && order.status !== "cancelled" && order.status !== "pending_payment"));
  if (body.format === "pdf") {
    // Two layouts, fonts, a QR and maybe a logo per request: throttled before
    // any of it is drawn (Codex review of #620).
    if (await isRoomLimited(req, "ticket-pdf", 30)) return await apiError("apiErr.tooManyRequests", 429);
    // The same calculation as the HTML receipt, laid out as the 80 mm ticket.
    try { return await ticketPdfResponse(req, db, actor.restaurantId, source, where, t, paid); }
    catch { return await apiError("apiErr.generic", 503); }
  }
  const receipt = buildReceipt(
    source.orders,
    {
      name: place?.name ?? "TableTap",
      timeZone: (place?.timezone as string | null) ?? DEFAULT_TIME_ZONE,
      locale: locale === "en" ? "en-US" : "es-MX",
      facturaUrl: paid ? receiptFacturaUrl(source, ticketSite(req.nextUrl.origin), place?.factura_requests_enabled) : undefined,
    },
    (key, vars) => translate(messages, key, vars),
    source.payment,
  );
  return NextResponse.json({ html: receipt.html, ...(source.version ? { version: source.version } : {}) });
}
