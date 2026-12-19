import { NextResponse, type NextRequest } from "next/server";
import { apiError } from "@/lib/api-error";
import { actingOwner } from "@/lib/api-guard";
import { isRoomLimited } from "@/lib/rate-limit";
import { createAdminClient } from "@/lib/supabase/admin";
import { dateLocale } from "@/lib/format";
import { DEFAULT_TIME_ZONE } from "@/lib/open-menus";
import { DEFAULT_LOCALE, messagesFor, translate } from "@/lib/i18n";
import { getLocale } from "@/lib/i18n/server";
import { isTicketFont } from "@/lib/ticket-font-ids";
import { ticketPdf } from "@/lib/ticket-pdf";
import { ticketPlace, ticketText } from "@/lib/ticket-place";
import { receiptModel } from "@/lib/receipt";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/settings/ticket-preview?font=plex — a sample ticket in one of the
 * three typefaces, so the owner chooses by looking (owner's request,
 * 2026-11-11). The header is the restaurant's own — name, logo, fiscal data,
 * address — and the lines, the visit card and the QR are made up. The owner's,
 * because the ticket font is chosen with the fiscal data, which is theirs.
 */
export async function GET(req: NextRequest) {
  if (await isRoomLimited(req, "ticket-preview", 20)) return await apiError("apiErr.tooManyRequests", 429);
  const actor = await actingOwner();
  if (!actor) return await apiError("apiErr.forbidden", 403);
  const font = req.nextUrl.searchParams.get("font");
  if (!isTicketFont(font)) return await apiError("apiErr.invalidRequest", 400);
  const locale = (await getLocale()) ?? DEFAULT_LOCALE;
  const messages = messagesFor(locale);
  const t = (key: string, vars?: Record<string, string | number>) => translate(messages, key, vars);
  try {
    const db = createAdminClient();
    const { data: r, error } = await db.from("restaurants").select("currency, timezone, tax_pct")
      .eq("id", actor.restaurantId).single();
    if (error || !r) return await apiError("apiErr.generic", 503);
    const cur = (r.currency as string) || "MXN";
    const items = [
      { qty: 2, name: t("ticketFont.sampleDish1"), price: 145 },
      { qty: 1, name: t("ticketFont.sampleDish2"), price: 98 },
      { qty: 3, name: t("ticketFont.sampleDish3"), price: 42 },
    ].map(item => ({ ...item, itemId: item.name, emoji: "", mods: {} }));
    const subtotal = items.reduce((sum, item) => sum + item.qty * item.price, 0);
    const tip = Math.round(subtotal * 0.1);
    const place = await ticketPlace(db, actor.restaurantId, t);
    const printedAt = new Date();
    const model = receiptModel([{
      id: "00000000-0000-0000-0000-000000000000", session_id: "00000000-0000-0000-0000-000000000000",
      created_at: new Date(printedAt.getTime() - 30 * 60_000).toISOString(),
      table_label: "4", items, subtotal, tip, total: subtotal + tip,
      currency: cur, pay_method: "cash", tax_pct: r.tax_pct,
    }], { name: place.name, locale: dateLocale(locale), timeZone: r.timezone ?? DEFAULT_TIME_ZONE }, t, undefined, printedAt);
    const loyalty = { last4: "0000", progress: 5, goal: 8, message: t("ticketFont.sampleLoyalty") };
    const site = process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : req.nextUrl.origin;
    const pdf = await ticketPdf(model, place, ticketText(t), loyalty, new URL("/dashboard/bills", site).toString(), font);
    return new NextResponse(new Uint8Array(pdf), { headers: {
      "content-type": "application/pdf",
      "content-disposition": `inline; filename="ticket-${font}.pdf"`,
      "cache-control": "no-store",
    } });
  } catch {
    return await apiError("apiErr.generic", 503);
  }
}
