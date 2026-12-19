import { cardLabel, saleAttachment } from "@/lib/loyalty/credential";
import { readDeviceCard } from "@/lib/loyalty/card-handles";
import { isRoomLimited, isTableLimited } from "@/lib/rate-limit";
import { NextResponse, type NextRequest } from "next/server";
import { apiError } from "@/lib/api-error";
import { jsonBody } from "@/lib/json-body";
import { getPlan } from "@/lib/plan-server";
import { createAdminClient } from "@/lib/supabase/admin";
import { activeProgramOf } from "@/lib/loyalty/server";
import { normalizeCode } from "@/lib/loyalty/code";
import { attachmentErrors } from "@/lib/loyalty/attachment";
import { cardEmailFor } from "@/lib/loyalty/card-email";
import { attachmentAccess, attachmentRow, cardForSale, receiptCard, type AttachmentTarget } from "@/lib/loyalty/attachment-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function attachmentProgram(restaurantId: string) {
  const plan = await getPlan(restaurantId);
  return activeProgramOf(restaurantId, plan?.limits ?? null);
}

/** Current attachment and availability; no complete bearer code leaves a bill. */
export async function GET(req: NextRequest) {
  if (await isRoomLimited(req, "loyalty-attach-read", 120)) return await apiError("apiErr.tooManyRequests", 429);
  try {
    const params = Object.fromEntries(req.nextUrl.searchParams);
    const access = await attachmentAccess(req, { ...params, preview: params.preview === "true" });
    if (!access) return await apiError("apiErr.forbidden", 403);
    const program = await attachmentProgram(access.restaurantId);
    if (!program) return NextResponse.json({ enabled: false, card: null });
    if (params.preview === "true") return NextResponse.json({ enabled: true, card: null });
    if (!access.orderId && !access.sessionId) return NextResponse.json({ enabled: false, card: null });
    // Settlement or a card replacement may have happened during the program lookup.
    const row = await attachmentRow(access, true);
    const open = row && !row.paid && !row.closed_at && row.status !== "cancelled"
      && (!access.sitting || row.loyalty_card_id === access.sitting.loyalty_card_id);
    const card = open && row.loyalty_card_id ? await receiptCard(access.restaurantId, row.loyalty_card_id, program) : null;
    // Where this sale's ticket will be emailed: masked for the floor, whole
    // for owner and manager, nothing for a diner's phone at the table.
    const email = card && access.staff ? await cardEmailFor(access.restaurantId, card.cardId ?? "", access.fullEmail) : null;
    return NextResponse.json({ enabled: Boolean(open), card: card ? { suffix: card.suffix, progress: card.progress, goal: card.goal, email } : null });
  } catch {
    return await apiError("apiErr.generic", 503);
  }
}

/** Code possession proves card ownership; the table cookie proves sitting ownership. */
export async function POST(req: NextRequest) {
  if (await isRoomLimited(req, "loyalty-attach", 30)) return await apiError("apiErr.tooManyRequests", 429);
  const body = await jsonBody<AttachmentTarget & { code?: unknown; remove?: unknown; currentCode?: unknown; device?: unknown; verify?: unknown }>(req);
  if (!body) return await apiError("apiErr.invalidRequest", 400);
  if (await isTableLimited(req, "loyalty-attach", typeof body.tableId === "string" ? body.tableId : null, 30)) {
    return await apiError("apiErr.tooManyRequests", 429);
  }
  try {
    const access = await attachmentAccess(req, body);
    if (!access) return await apiError("apiErr.forbidden", 403);
    const code = typeof body.code === "string" ? normalizeCode(body.code) : null;
    const device = body.device === true && !body.preview && !access.staff ? await readDeviceCard(req, access.restaurantId) : null;
    const db = createAdminClient();
    const scopedDevice = device ? await db.from("loyalty_cards").select("id").eq("id", device.id)
      .eq("credential_digest", device.digest).eq("restaurant_id", access.restaurantId).maybeSingle() : null;
    if (scopedDevice?.error) return await apiError("apiErr.generic", 503);
    const deviceId = scopedDevice?.data?.id;
    if (!code && !deviceId && !(body.remove === true && access.staff)) return await apiError("rewards.invalid", 400);
    const program = await attachmentProgram(access.restaurantId);
    if (!program) return await apiError("loyaltyAttach.off", 409);
    if (body.preview === true) {
      const id = code ? await cardForSale(access.restaurantId, code) : null;
      if (!id) return await apiError("loyaltyAttach.unknown", 404);
      const card = await receiptCard(access.restaurantId, id, program);
      if (!card) return await apiError("loyaltyAttach.unknown", 404);
      return NextResponse.json({ outcome: "attached", card: { suffix: card.suffix, progress: card.progress, goal: card.goal, attachment: saleAttachment(access.restaurantId, id) } });
    }
    if (!access.orderId && !access.sessionId) return await apiError("loyaltyAttach.gone", 404);
    const row = await attachmentRow(access);
    if (!row || row.closed_at || row.status === "cancelled") return await apiError("loyaltyAttach.gone", 404);
    if (row.paid) return await apiError("loyaltyAttach.paid", 409);
    if (body.verify === true) {
      if (!access.staff) return await apiError("apiErr.forbidden", 403);
      const presented = code ? await cardForSale(access.restaurantId, code) : null;
      return presented && presented === row.loyalty_card_id
        ? NextResponse.json({ matches: true }) : await apiError("loyaltyAttach.unknown", 404);
    }
    if (body.remove === true) {
      // Conditional writes keep a concurrent payment/closure from being edited.
      let query = access.orderId
        ? db.from("orders").update({ loyalty_card_id: null }).eq("id", access.orderId).eq("paid", false).neq("status", "cancelled")
        : db.from("table_sessions").update({ loyalty_card_id: null }).eq("id", access.sessionId!).is("closed_at", null);
      if (!access.staff) {
        const own = deviceId ?? await cardForSale(access.restaurantId, code!);
        if (!own) return await apiError("loyaltyAttach.unknown", 404);
        query = query.eq("loyalty_card_id", own);
      }
      const { data, error } = await query.eq("restaurant_id", access.restaurantId).select("id").maybeSingle();
      if (error) return await apiError("apiErr.generic", 503);
      if (!data) return await apiError("loyaltyAttach.gone", 404);
      return NextResponse.json({ outcome: "removed", card: null });
    }
    // A diner replaces a different card only with that card's code, the same
    // proof removing it takes (review access1); staff replace it freely.
    const cardId = deviceId ?? (code ? await cardForSale(access.restaurantId, code) : null);
    if (!cardId) return await apiError("loyaltyAttach.unknown", 404);
    const currentCode = typeof body.currentCode === "string" ? normalizeCode(body.currentCode) : null;
    const { data, error } = await db.rpc("attach_loyalty_card_by_card", {
      p_restaurant: access.restaurantId, p_card: cardId, p_order: access.orderId,
      p_session: access.sessionId, p_actor: access.actor, p_staff: access.staff,
      p_current_card: currentCode ? await cardForSale(access.restaurantId, currentCode) : null,
    });
    if (error || !data) return await apiError("apiErr.generic", 503);
    if (data.outcome !== "attached") {
      const refusal = attachmentErrors[data.outcome as keyof typeof attachmentErrors];
      return refusal ? await apiError(refusal.key, refusal.status, undefined, { outcome: data.outcome })
        : await apiError("apiErr.generic", 503);
    }
    return NextResponse.json({ outcome: "attached", card: { suffix: cardLabel(cardId), progress: data.progress, goal: data.goal } });
  } catch {
    return await apiError("apiErr.generic", 503);
  }
}
