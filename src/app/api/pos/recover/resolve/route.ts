import { NextRequest, NextResponse } from "next/server";
import { actingManager } from "@/lib/api-guard";
import { apiError } from "@/lib/api-error";
import { jsonBody } from "@/lib/json-body";
import { createAdminClient } from "@/lib/supabase/admin";
import { openShift, shiftWithdrawals } from "@/lib/cash-shift-server";
import { withdrawalCounts } from "@/lib/cash-drawer";
import { RESOLUTION_ERRORS, validResolution } from "@/lib/held-resolution";
import { logEvent } from "@/lib/activity-log";
import { logDetail } from "@/lib/log-detail";

export const runtime = "nodejs";

/**
 * Only recorded withdrawals in this manager's open shift can back returned
 * cash, and only the ones resolve_held_sale accepts: not a tips payout, and
 * not one already backing another resolution (full review M2, screens #3),
 * and not one still awaiting approval or rejected: that cash never left.
 */
export async function GET(): Promise<NextResponse> {
  const actor = await actingManager();
  if (!actor) return await apiError("apiErr.forbidden", 403);
  try {
    const shift = await openShift(actor.restaurantId);
    const withdrawals = (shift ? await shiftWithdrawals(actor.restaurantId, shift.id) : [])
      .filter(w => w.purpose === "other" && !w.linked && withdrawalCounts(w));
    return NextResponse.json({ restaurantId: actor.restaurantId, shiftId: shift?.id ?? null, shiftCurrency: shift?.currency ?? null, withdrawals });
  } catch { return await apiError("apiErr.generic", 503); }
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  const actor = await actingManager();
  if (!actor) return await apiError("apiErr.forbidden", 403);
  const body = await jsonBody<Record<string, unknown>>(req);
  if (!validResolution(body) || body.restaurantId !== actor.restaurantId) return await apiError("apiErr.heldResolveInvalid", 400);
  const amount = Math.round(body.amount * 100) / 100;
  const db = createAdminClient();
  // Cash handed back with no withdrawal chosen: the payout is recorded with the
  // receipt, in one transaction, and the drawer checked after both. Recorded
  // first, its room check could not see the held cash (sweep-bills 2).
  const { data, error } = body.disposition === "returned_cash" && !body.payoutId
    ? await db.rpc("resolve_held_return_v1", {
      p_restaurant: actor.restaurantId, p_ref: body.posRef, p_actor: actor.email,
      p_reason: body.reason.trim(), p_collector: body.collector.trim(),
      p_amount: amount, p_currency: body.currency, p_collected_at: body.collectedAt,
      p_seen_payouts: body.seenPayoutIds ?? [],
    })
    : await db.rpc("resolve_held_sale", {
      p_restaurant: actor.restaurantId, p_ref: body.posRef, p_actor: actor.email,
      p_reason: body.reason.trim(), p_disposition: body.disposition, p_collector: body.collector.trim(),
      p_amount: amount, p_currency: body.currency, p_collected_at: body.collectedAt,
      p_payment: body.paymentId ?? null, p_cash_receipt: body.cashReceiptId ?? null, p_payout: body.payoutId ?? null,
    });
  if (error) {
    const mapped = RESOLUTION_ERRORS[error.message];
    if (mapped) return await apiError(`apiErr.${mapped[0]}`, mapped[1]);
    if (error.code === "23505") return await apiError("apiErr.heldResolveLinkUsed", 409);
    if (error.code === "PT422") return await apiError("apiErr.cashWithdrawalOverDrawer", 409);
    if (error.code === "PT409") return await apiError("apiErr.heldResolveDecided", 409);
    return await apiError("apiErr.generic", 503);
  }
  if (!data) return await apiError("apiErr.generic", 503);
  // The payout this return recorded is on the shift's trail like any other
  // withdrawal; keyed by its id, a replay logs it once (reviewbills2).
  if (body.disposition === "returned_cash" && !body.payoutId && data.payout_id) {
    await logEvent({
      operationKey: `withdrawal:${data.payout_id}`, restaurantId: actor.restaurantId, actor: actor.email,
      entity: "cash", action: "created",
      detail: logDetail({ withdrawal: amount.toFixed(2), note: body.reason.trim().slice(0, 140), currency: body.currency }),
    });
  }
  // The RPC returns its immutable record on both the first call and a retry.
  return NextResponse.json(data);
}
