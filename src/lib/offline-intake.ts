import { withoutOfflineLoyalty } from "@/lib/offline-loyalty";
import { saleCard } from "@/lib/loyalty/sale-card";
import { NextResponse } from "next/server";
import type { Actor } from "@/lib/api-guard";
import { apiError } from "@/lib/api-error";
import { spendRefusal } from "@/lib/saldo/route-refusal";
import { guardOrder } from "@/lib/order-guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { readOfflineContext } from "@/lib/offline-authority";
import { offlineCharge, offlineLines, tooManyOfflineReferences } from "@/lib/offline-sale";
import type { PosSaleBody } from "@/lib/pos-sale";
import { ringOffline } from "@/lib/pos-offline";
import { MAX_CART_LINES, MAX_TILL_LINES } from "@/lib/cart-limits";

/** Receiving collected money is separate from allowing a new sale. A durable
 * queue entry lets the device sign out while a manager reviews the exception. */
export async function receiveOffline(actor: Actor, body: PosSaleBody & { offline?: unknown }, queueOnly = false): Promise<NextResponse> {
  // Saldo is never taken offline: two tills could spend the same balance.
  if (body.method === "saldo" || body.saldoQuote !== undefined) return await spendRefusal("offline");
  if (body.method !== "cash" && body.method !== "card") return await apiError("apiErr.offlineMethod", 400);
  const original = body.offline as Record<string, unknown> | null;
  // Check the money separately from a wrong device clock. The original time
  // stays in the immutable receipt; only a manager can supply a corrected one.
  const charge = original && typeof original.at === "string" && original.at.length <= 80
    ? offlineCharge({ ...original, at: new Date().toISOString() }) : null;
  const lines = offlineLines(body.items);
  if (!charge || (body.note != null && typeof body.note !== "string")
    || (body.customerName != null && typeof body.customerName !== "string")
    || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(body.posRef ?? "")
    || !Array.isArray(body.items) || !body.items.length || body.items.length > MAX_CART_LINES
    || lines.length !== body.items.length) {
    return await apiError("apiErr.offlineSale", 400, undefined, { held: true });
  }
  // Upload only ever queues; the till's own send may ring (ORDER_CHANNELS).
  const guard = guardOrder({ channel: queueOnly ? "upload" : "offline", restaurantId: actor.restaurantId });
  const db = createAdminClient();
  // A queued receipt is immutable. Always revisit it before attempting the
  // ordinary writer, even if the plan or menu has since changed back.
  const { data: queued, error } = await db.from("offline_sale_queue").select("pos_ref")
    .eq("restaurant_id", actor.restaurantId).eq("pos_ref", body.posRef!).maybeSingle();
  if (error) return await apiError("apiErr.orderCreate", 503, undefined, { held: true });
  // A frozen or downgraded plan, or a suspension, queues it for a manager.
  const { blocked, suspended } = await guard.intake(db);
  // More lines than a till sale may carry: held before the till capped its
  // cart. Never rung on its own; queued whole so a manager approves or
  // resolves it, instead of refused and stranded on the tablet (bl39 #4).
  const oversized = body.items!.length > MAX_TILL_LINES;
  const tooManyRefs = tooManyOfflineReferences(lines);
  let reason = "";
  if (guard.rings && !queued && !oversized && !tooManyRefs && !blocked && !suspended && offlineCharge(body.offline)) {
    const res = await ringOffline(actor, body);
    if (res.ok || res.status !== 409) return res;
    const data = await res.clone().json();
    if (!["apiErr.offlineCollector", "apiErr.offlineApproval", "recovery.currencyChanged", "apiErr.offlineCurrencyRequired", "apiErr.restaurantClosing", "apiErr.restaurantSuspended", "apiErr.offlineShiftClosed"].includes(data.reviewReason)) return res;
    reason = data.reviewReason;
  } else if (blocked) reason = "recovery.planChanged";
  else if (suspended) reason = "apiErr.restaurantSuspended";
  // Older receipts still have valid amounts. Their age is a review reason,
  // rather than a reason to leave collected money stranded on a tablet.
  if (!offlineCharge(body.offline)) reason = offlineCharge(body.offline, Date.now(), true)
    ? "apiErr.offlineTooOld" : "recovery.clockCheck";
  if (oversized && !blocked && !suspended) reason = "apiErr.offlineTooManyLines";
  if (tooManyRefs) reason = "apiErr.offlineTooManyRefs";
  const context = readOfflineContext(body.collectorContext, actor.restaurantId);
  const loyalty = await saleCard(actor.restaurantId, body.loyaltyCode, true, body.loyaltyAttachment).catch(() => null);
  if (!loyalty) return await apiError("apiErr.orderCreate", 503, undefined, { held: true });
  const receipt = { ...withoutOfflineLoyalty(body), ...(loyalty.cardId ? { loyaltyCardId: loyalty.cardId } : {}) };
  const { data, error: writeError } = await db.rpc("queue_offline_sale", {
    p_restaurant: actor.restaurantId, p_ref: body.posRef, p_body: receipt,
    p_collector: context?.collector ?? null, p_currency: context?.currency ?? (["MXN", "USD"].includes(String(body.currency)) ? body.currency : null),
    p_actor: actor.email, p_reason: reason || "apiErr.offlineApproval",
  });
  if (writeError || !data) return await apiError("apiErr.orderCreate", 503, undefined, { held: true });
  if (data.outcome === "conflict") return await apiError("apiErr.posMismatch", 409, undefined, { held: true });
  return NextResponse.json(data.receipt ? { ...data, receipt: withoutOfflineLoyalty(data.receipt) } : data);
}
