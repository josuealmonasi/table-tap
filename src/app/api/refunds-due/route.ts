import { NextRequest, NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { jsonBody } from "@/lib/json-body";
import { actingDecider, withinDecisionLimit } from "@/lib/api-guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { refundDue } from "@/lib/refund-due";

export const runtime = "nodejs";

/**
 * POST /api/refunds-due — give a diner back a card payment that arrived for a
 * bill already collected. Body: `{ id }`, a row of `refunds_due`.
 *
 * Owner or manager, the same line as cancelling a paid order: both move money
 * back out. Read and written with the secret key, scoped to the actor's own
 * restaurant — the id alone never reaches another one's row.
 *
 * Not refused on a locked subscription. The money is the diner's, and a
 * billing dispute with the restaurant is no reason to keep it from them.
 */
export async function POST(req: NextRequest): Promise<NextResponse> {
  const decider = await actingDecider();
  if (!decider) return await apiError("apiErr.forbidden", 403);
  const { actor } = decider;

  const body = await jsonBody<{ id?: unknown }>(req);
  if (!body || typeof body.id !== "string") return await apiError("apiErr.invalidRequest", 400);

  const db = createAdminClient();
  // Support gives back up to the owner's limit; above it the refund waits for
  // a manager. The amount is fixed when the row is written.
  if (decider.limit !== null) {
    const { data: due, error } = await db.from("refunds_due").select("amount")
      .eq("id", body.id).eq("restaurant_id", actor.restaurantId).maybeSingle();
    if (error) return await apiError("apiErr.verifyOrders", 503);
    if (!due) return await apiError("apiErr.orderNotFound", 404);
    if (!withinDecisionLimit(decider, Number(due.amount))) return await apiError("apiErr.supportOverLimit", 403);
  }

  // Every decider's id goes down: the database reads the role as it is now, so
  // a manager demoted to Support mid-request is capped too (review845 finding 3).
  const answer = await refundDue(db, actor.restaurantId, body.id, actor.email, undefined, actor.userId);
  if (!answer.ok) return await apiError(answer.error, answer.status);
  return NextResponse.json({ ok: true, amount: answer.amount, alreadyInStripe: answer.alreadyInStripe, feePending: answer.feePending ?? false });
}
