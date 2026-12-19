import { NextRequest, NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { actingManagerWithRestaurant } from "@/lib/api-guard";
import { jsonBody } from "@/lib/json-body";
import { isRateLimited } from "@/lib/rate-limit";
import { isUuid, loadKey } from "@/lib/saldo/load-request";
import { sendAfterDecision } from "@/lib/saldo/refund-attempt";
import { settleRefund } from "@/lib/saldo/refunds";
import { refundRefusal } from "@/lib/saldo/route-refusal";
import { createAdminClient } from "@/lib/supabase/admin";

export const runtime = "nodejs";

// POST /api/saldo/refund/settle { kind: "refund" | "obligation", id, action: "retry" | "cash" | "terminal", terminalRef?, key }
//
// A manager or the owner settles a refund Stripe reported failed, one way: ask
// Stripe again, or record the cash or terminal return they just made. While
// Stripe's last answer is unknown both are refused, so a customer is never
// paid twice.
export async function POST(req: NextRequest) {
  const found = await actingManagerWithRestaurant();
  if (!found) return await apiError("apiErr.forbidden", 403);
  const { actor, userId } = found;
  if (await isRateLimited(`saldo-refund-settle:${actor.restaurantId}:${userId}`, 30, 60, "refuse")) {
    return await apiError("apiErr.tooManyWait", 429);
  }
  const body = await jsonBody<{ kind?: unknown; id?: unknown; action?: unknown; terminalRef?: unknown; key?: unknown }>(req);
  const key = loadKey(body?.key);
  if (!key) return await refundRefusal("client_key");
  if ((body?.kind !== "refund" && body?.kind !== "obligation") || !isUuid(body.id)) return await refundRefusal("refund");
  const action = body.action;
  if (action !== "retry" && action !== "cash" && action !== "terminal") return await refundRefusal("refund_action");
  if (body.terminalRef != null && typeof body.terminalRef !== "string") return await refundRefusal("terminal_ref");

  const db = createAdminClient();
  const settled = await settleRefund(db, actor.restaurantId, { kind: body.kind, id: body.id }, action,
    body.terminalRef ?? null, userId, key);
  if (!settled.ok) return await refundRefusal(settled.refusal);
  const status = await sendAfterDecision(db, actor.restaurantId, settled.data);
  return NextResponse.json({ kind: settled.data.kind, id: settled.data.id, status, amountCents: settled.data.amount_cents,
    replayed: settled.data.replayed }, { headers: { "Cache-Control": "private, no-store" } });
}
