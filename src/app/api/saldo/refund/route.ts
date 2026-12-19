import { NextRequest, NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { actingManagerWithRestaurant } from "@/lib/api-guard";
import { jsonBody } from "@/lib/json-body";
import { isRateLimited } from "@/lib/rate-limit";
import { isUuid, loadKey } from "@/lib/saldo/load-request";
import { sendAfterDecision } from "@/lib/saldo/refund-attempt";
import { refundLoad } from "@/lib/saldo/refunds";
import { refundRefusal } from "@/lib/saldo/route-refusal";
import { createAdminClient } from "@/lib/supabase/admin";

export const runtime = "nodejs";

// POST /api/saldo/refund { fundingId, amountCents, terminalRef?, key }
//
// A manager or the owner gives back up to what is left of one top-up, the way
// it came in: its Stripe charge, cash from the open shift, or the terminal
// (with the return's reference). The balance is debited in the same database
// transaction, before Stripe is asked. `status` pending means Stripe has not
// answered yet; failed means the money is still owed and must be settled.
export async function POST(req: NextRequest) {
  const found = await actingManagerWithRestaurant();
  if (!found) return await apiError("apiErr.forbidden", 403);
  const { actor, userId } = found;
  if (await isRateLimited(`saldo-refund:${actor.restaurantId}:${userId}`, 30, 60, "refuse")) {
    return await apiError("apiErr.tooManyWait", 429);
  }
  const body = await jsonBody<{ fundingId?: unknown; amountCents?: unknown; terminalRef?: unknown; key?: unknown }>(req);
  const key = loadKey(body?.key);
  if (!key) return await refundRefusal("client_key");
  if (!isUuid(body?.fundingId)) return await refundRefusal("funding");
  const amount = body.amountCents;
  if (typeof amount !== "number" || !Number.isSafeInteger(amount) || amount <= 0) return await refundRefusal("amount");
  if (body.terminalRef != null && typeof body.terminalRef !== "string") return await refundRefusal("terminal_ref");

  const db = createAdminClient();
  const refund = await refundLoad(db, actor.restaurantId, body.fundingId, amount, body.terminalRef ?? null, userId, key);
  if (!refund.ok) return await refundRefusal(refund.refusal);
  const status = await sendAfterDecision(db, actor.restaurantId, refund.data);
  return NextResponse.json({ refundId: refund.data.id, status, amountCents: refund.data.amount_cents,
    replayed: refund.data.replayed }, { headers: { "Cache-Control": "private, no-store" } });
}
