import { NextResponse, type NextRequest } from "next/server";
import { apiError } from "@/lib/api-error";
import { jsonBody } from "@/lib/json-body";
import { isRateLimited, isRoomLimited, isTableLimited } from "@/lib/rate-limit";
import { messagesFor, translate } from "@/lib/i18n";
import { DEFAULT_TIME_ZONE } from "@/lib/open-menus";
import { getLocale } from "@/lib/i18n/server";
import { mailConfigured, sendMail } from "@/lib/mail";
import { buildReceipt, type ReceiptVersion } from "@/lib/receipt";
import { MAX_RECEIPT_ORDERS, readOrderReceipt, readSlotReceipt, RECEIPT_SETTLING, ReceiptReadError, type ReceiptSource } from "@/lib/receipt-source";
import { createAdminClient } from "@/lib/supabase/admin";
import { isValidEmail, normalizeEmail } from "@/lib/email";
import { dateLocale } from "@/lib/format";
import { printableReceipt } from "@/lib/print-document";
import { ticketPdfFile, ticketPdfResponse, ticketSite } from "@/lib/ticket-pdf-response";
import { ticketHeaderLines, ticketPlace } from "@/lib/ticket-place";
import { canReadOrderReceipt, canReadSlotReceipt } from "@/lib/receipt-access";
import { readFacturaIntake } from "@/lib/facturas/intake";
import { receiptFacturaUrl } from "@/lib/receipt-factura";
import { canonicalReceiptId } from "@/lib/receipt-ids";

export const runtime = "nodejs";

/**
 * How many times one order may be emailed in a day.
 *
 * Generous for the honest case — sent, mistyped, sent again, and one spare —
 * and useless as a way to reach strangers from our domain.
 */
const RESENDS_PER_ORDER = 4;

/**
 * POST /api/receipt — a diner asks for their own receipt by email.
 *
 * The address is used for this one message and then forgotten. It is never
 * written to the database: an order row is kept for years as the restaurant's
 * accounting record, so an address stored beside it would outlive its purpose
 * by about that much. What stays is `receipt_sent_at` — a timestamp, which
 * answers "did this order get a receipt?" without keeping anybody's address.
 *
 * That is the whole promise made on the screen where they type it, and it is
 * only worth making if the code keeps it.
 *
 * Rate limited by the room, then by the order's table, then by the order: an
 * open endpoint that sends mail to any address is a way to use our sender to
 * bother strangers.
 */
export async function POST(req: NextRequest): Promise<NextResponse> {
  // Confirmation reads have their own allowance for phones on shared Wi-Fi.
  const statusOnly = req.nextUrl.searchParams.get("status") === "1";
  const facturaOnly = !statusOnly && req.nextUrl.searchParams.get("factura") === "1";
  const body = await jsonBody<{
    orderId?: string;
    orderIds?: string[];
    email?: string;
    delivery?: "print";
    /** With delivery "print": the 80 mm ticket instead of the email's HTML. */
    format?: "html" | "pdf";
    paymentId?: string;
    version?: ReceiptVersion;
  }>(req);
  const printing = body?.delivery === "print";
  // Only sending mail refuses when the limiter cannot count; a status read,
  // a print and the invoice link stay available.
  const onLimiterError = statusOnly || printing || facturaOnly ? "allow" : "refuse";
  const bucket = statusOnly ? "receipt-status" : facturaOnly ? "receipt-factura" : "receipt";
  if (await isRoomLimited(req, bucket, statusOnly || facturaOnly ? 50 : 5, 60, onLimiterError)) {
    return await apiError("apiErr.tooManyRequests", 429);
  }
  if (!body) return await apiError("apiErr.invalidRequest", 400);
  const { orderId, orderIds, email } = body;
  const paymentId = canonicalReceiptId(body.paymentId);
  if ((body.paymentId !== undefined && (!paymentId || statusOnly))
    || (orderIds !== undefined && !Array.isArray(orderIds))
    || (body.version !== undefined && (!body.version || !Array.isArray(body.version.adjustmentIds)))) {
    return await apiError("apiErr.invalidRequest", 400);
  }
  // One ticket, or every ticket a table settled together. Capped: a table
  // settles a handful of orders, and an uncapped list is a way to make one
  // request read the whole table and build an enormous email.
  // Refused above the cap, never shortened to it: the first 40 of 41 orders
  // went out by email as the whole bill, MX$10 short (sweep 4, finding 2).
  const requested = orderIds?.length ? orderIds : orderId === undefined ? [] : [orderId];
  if (requested.length > MAX_RECEIPT_ORDERS) return await apiError("receipt.tooManyOrders", 413);
  const canonical = requested.map(canonicalReceiptId);
  if (canonical.some(id => id === null)) return await apiError("apiErr.invalidRequest", 400);
  const ids = [...new Set(canonical.filter((id): id is string => id !== null))];
  const address = normalizeEmail(String(email ?? ""));
  if ((!paymentId && ids.length === 0) || (!statusOnly && !printing && !facturaOnly && !isValidEmail(address))) {
    return await apiError("receipt.badEmail", 400);
  }

  const db = createAdminClient();
  let source: ReceiptSource;
  try {
    source = paymentId
      ? await readSlotReceipt(db, paymentId, undefined, body.version,
        (payment, splitId, tableId) => canReadSlotReceipt(req, db, payment, splitId, tableId))
      : await readOrderReceipt(db, ids, true, orderIds, body.version,
        (restaurantId, orders) => canReadOrderReceipt(req, db, restaurantId, orders), statusOnly);
  } catch (error) {
    const status = error instanceof ReceiptReadError ? error.status : 503;
    // Paid by card a moment ago, not yet confirmed by Stripe: the phone waits and asks again.
    if (status === RECEIPT_SETTLING) return await apiError("receipt.confirming", 409, undefined, { settling: true });
    return await apiError(status === 403 ? "apiErr.forbidden" : status === 404 ? "apiErr.notFound" : "apiErr.generic", status);
  }
  if (statusOnly) return NextResponse.json({ ok: true }, { headers: { "Cache-Control": "private, no-store" } });
  if (facturaOnly) {
    // Unreadable shows the link: the page it opens reads the setting again.
    const intake = await readFacturaIntake(db, source.restaurantId).catch(() => null);
    return NextResponse.json({ facturaUrl: receiptFacturaUrl(source, undefined, intake?.open) ?? null }, { headers: { "Cache-Control": "private, no-store" } });
  }
  // The room was counted before reading the receipt to discover its table.
  if (await isTableLimited(req, "receipt", source.tableId, 5, 60, onLimiterError)) {
    return await apiError("apiErr.tooManyRequests", 429);
  }
  // Charge each authorized order or slot payment once per request, by its canonical ID.
  for (const id of paymentId ? [paymentId] : ids) {
    if (await isRateLimited(`${printing ? "receipt-print" : "receipt-order"}:${id}`, printing ? 20 : RESENDS_PER_ORDER, 86_400, onLimiterError)) {
      return await apiError("apiErr.tooManyRequests", 429);
    }
  }

  const { data: restaurant } = await db
    .from("restaurants")
    .select("name, timezone")
    .eq("id", source.restaurantId)
    .single();

  const locale = await getLocale();
  const messages = messagesFor(locale);
  const t = (key: string, vars?: Record<string, string | number>) =>
    translate(messages, key, vars);

  const where = {
    name: restaurant?.name ?? "TableTap",
    timeZone: restaurant?.timezone ?? DEFAULT_TIME_ZONE,
    locale: dateLocale(locale),
  };
  // The diner's paper is the same 80 mm ticket the till prints (owner,
  // 2026-12-04): the email's layout on paper looked like an email.
  if (printing && body.format === "pdf") {
    // Fonts, a QR and maybe a logo per request: the staff route's throttle too.
    if (await isRoomLimited(req, "ticket-pdf", 30)) return await apiError("apiErr.tooManyRequests", 429);
    try { return await ticketPdfResponse(req, db, source.restaurantId, source, where, t); }
    catch { return await apiError("apiErr.generic", 503); }
  }
  // The slip's legal header, as the 80 mm ticket prints it. Best effort: a
  // failed read leaves the name alone, never the diner without a receipt.
  const place = await ticketPlace(db, source.restaurantId, t).catch(() => null);
  const printedAt = new Date();
  const site = ticketSite(req.nextUrl.origin);
  const facturaUrl = receiptFacturaUrl(source, site, place?.facturaRequests);
  const receipt = buildReceipt(source.orders, { ...where, header: place ? ticketHeaderLines(place) : [], facturaUrl }, t, source.payment, printedAt);
  // Slot receipts already have their immutable payment id. Order copies keep
  // the included adjustment ids: an empty list still names the original bill.
  // The print/save path uses the same renderer as POS and email, without
  // sending mail or recording an email timestamp.
  if (printing) return NextResponse.json({ html: printableReceipt(receipt.html, receipt.subject), ...(source.version ? { version: source.version } : {}) });
  // The 80 mm ticket rides along, as on the card's automatic email: the
  // thermal-looking copy with the legal data and the visit card. A PDF that
  // cannot be drawn never holds back the receipt itself.
  const attachment = await ticketPdfFile(db, source.restaurantId, source, where, t, site, place ?? undefined, printedAt).catch(() => null);
  const result = await sendMail({
    to: address,
    subject: receipt.subject,
    text: receipt.text,
    html: receipt.html,
    fromName: restaurant?.name ?? "TableTap",
    ...(attachment ? { attachments: [attachment] } : {}),
  });

  // Only a timestamp, and only when it actually went. If mail is not
  // configured yet the diner is told plainly rather than thanked for nothing.
  if (result.sent && source.orders.length) {
    await db
      .from("orders")
      .update({ receipt_sent_at: new Date().toISOString() })
      .in("id", source.orders.map(o => o.id))
      .eq("restaurant_id", source.restaurantId);
  }

  if (!result.sent) {
    return await apiError(
      mailConfigured() ? "receipt.failed" : "receipt.notReady",
      503,
    );
  }
  return NextResponse.json({ ok: true, ...(source.version ? { version: source.version } : {}) });
}
