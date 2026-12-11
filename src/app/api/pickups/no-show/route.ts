import { NextRequest, NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { actingManagerWithRestaurant } from "@/lib/api-guard";
import { jsonBody } from "@/lib/json-body";
import { noShowRefusal, resolveNoShow } from "@/lib/pickup-handoff";
import { executeOrderRefund, orderRefunds } from "@/lib/refunds/operations";

export const runtime = "nodejs";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * POST /api/pickups/no-show — { orderId, decision: "refund" | "keep", reason, ref }
 *
 * A manager or owner records that a ready pickup was never collected, 30
 * minutes after the later of its promise and its readiness, and decides
 * whether the customer gets the money back. The database records the decision
 * apart from the status and, for a refund, prepares a full return on the
 * order (resolve_pickup_no_show_v1): the food was made, so no stock goes back.
 * `ref` makes a retry the same request. The Connect refund is then sent the
 * way every return is; one Stripe could not finish stays in Pedidos' returns.
 */
export async function POST(req: NextRequest): Promise<NextResponse> {
  const found = await actingManagerWithRestaurant();
  if (!found) return await apiError("apiErr.forbidden", 403);
  const { actor, userId } = found;
  const body = await jsonBody<{ orderId?: unknown; decision?: unknown; reason?: unknown; ref?: unknown }>(req);
  const orderId = typeof body?.orderId === "string" && UUID.test(body.orderId) ? body.orderId : null;
  const decision = body?.decision === "refund" || body?.decision === "keep" ? body.decision : null;
  const reason = typeof body?.reason === "string" ? body.reason.trim() : "";
  const ref = typeof body?.ref === "string" && UUID.test(body.ref) ? body.ref : null;
  if (!orderId || !decision || !reason || reason.length > 500 || !ref) {
    return await apiError("apiErr.invalidRequest", 400);
  }
  try {
    const result = await resolveNoShow(actor.restaurantId, userId, actor.email, { orderId, decision, reason, ref });
    if (result.outcome !== "resolved") {
      const [key, status] = noShowRefusal(result.outcome);
      return await apiError(key, status);
    }
    let refundPending = false;
    if (result.adjustment) {
      for (const op of await orderRefunds(actor.restaurantId, result.adjustment)) {
        if (op.source === "stripe" && op.status !== "succeeded") {
          // The refund rereads the role as it is now, like every return.
          await executeOrderRefund(actor.restaurantId, op.id, actor.email, undefined, { supportUser: userId })
            .catch(error => console.error("no-show refund remains outstanding", op.id, error));
        }
      }
      refundPending = (await orderRefunds(actor.restaurantId, result.adjustment)).some(o => o.status !== "succeeded");
    }
    return NextResponse.json({ ok: true, decision: result.decision, replay: result.replay === true, refundPending });
  } catch {
    return await apiError("apiErr.verifyOrders", 503);
  }
}
