import { NextRequest, NextResponse } from "next/server";
import { actingDecider, actingManager, withinDecisionLimit } from "@/lib/api-guard";
import { apiError } from "@/lib/api-error";
import { jsonBody } from "@/lib/json-body";
import { createAdminClient } from "@/lib/supabase/admin";
import { executeOrderRefund, orderRefunds } from "@/lib/refunds/operations";
import { attributeReturn } from "@/lib/refunds/attribution";
import { prepareReturn, type ReturnRequest } from "@/lib/refunds/prepare";
import { SupportLimitRefusal, supportRefundBlocker } from "@/lib/support-queue";

export async function GET(): Promise<NextResponse> {
  // Support reads the queue it decides from.
  const actor = (await actingDecider())?.actor;
  if (!actor) return await apiError("apiErr.forbidden", 403);
  try { return NextResponse.json({ refunds: await orderRefunds(actor.restaurantId) }); }
  catch { return await apiError("apiErr.verifyOrders", 503); }
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  const decider = await actingDecider();
  if (!decider) return await apiError("apiErr.forbidden", 403);
  const { actor } = decider;
  const body = await jsonBody<ReturnRequest & { id?: string; confirmReturned?: boolean; drawer?: "original" | "me"; refundId?: string }>(req);
  try {
    if (body?.dueId !== undefined) return await apiError("apiErr.duplicateRefundUseDue", 409);
    // Choosing what to give back and whose drawer it came from stays with a
    // manager; Support finishes a refund already prepared, within its limit.
    if (body?.action === "attribute" || body?.action === "prepare") {
      const manager = await actingManager();
      if (!manager) return await apiError("apiErr.forbidden", 403);
      return body.action === "attribute" ? await attributeReturn(body, manager) : await prepareReturn(body, manager);
    }
    if (body?.action !== undefined) return await apiError("apiErr.invalidRequest", 400);
    if (!body?.id) return await apiError("apiErr.invalidRequest", 400);
    const db = createAdminClient();
    const { data: operation, error } = await db.from("refund_operations")
      .select("id, source, status, original_collector, amount").eq("id", body.id).eq("restaurant_id", actor.restaurantId).maybeSingle();
    if (error) return await apiError("apiErr.verifyOrders", 503);
    if (!operation) return await apiError("apiErr.orderNotFound", 404);
    const support = decider.limit !== null;
    const blocker = support ? supportRefundBlocker(operation) : null;
    if (blocker) return await apiError(blocker, 403);
    if (!withinDecisionLimit(decider, Number(operation.amount))) return await apiError("apiErr.supportOverLimit", 403);
    if (operation.source === "review") return await apiError("apiErr.refundReviewRequired", 409);
    if (operation.source === "stripe") {
      let completed: boolean;
      try {
        completed = await executeOrderRefund(actor.restaurantId, operation.id, actor.email, undefined,
          // Every decider's id: the database rereads the role (review845 finding 3).
          { allowReview: !support, supportUser: actor.userId });
      } catch (error) {
        if (error instanceof SupportLimitRefusal) return await apiError("apiErr.supportOverLimit", 403);
        throw error;
      }
      return NextResponse.json({ ok: true, completed });
    }
    if (body.confirmReturned !== true || !["original", "me"].includes(body.drawer ?? "")) {
      return await apiError("apiErr.invalidRequest", 400);
    }
    const payout = body.drawer === "original" ? operation.original_collector : actor.email;
    if (!payout) return await apiError("apiErr.refundReviewRequired", 409);
    const { data, error: writeError } = await db.rpc("finish_refund_operation_v2", {
      p_restaurant: actor.restaurantId, p_operation: operation.id, p_actor: actor.email,
      p_refunds: [], p_status: "succeeded", p_payout: payout,
    });
    if (writeError || data?.outcome !== "completed") return await apiError("apiErr.refundFailed", 503);
    return NextResponse.json({ ok: true, completed: true });
  } catch { return await apiError("apiErr.verifyOrders", 503); }
}
