import { NextRequest, NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { jsonBody } from "@/lib/json-body";
import { actingCardKeeper } from "@/lib/api-guard";
import { getPlan } from "@/lib/plan-server";
import { logEvent } from "@/lib/activity-log";
import { logDetail } from "@/lib/log-detail";
import { normalizeCode } from "@/lib/loyalty/code";
import { loyaltyOn } from "@/lib/loyalty/server";
import { adjustReason, adjustStamps, type AdjustRefusal } from "@/lib/loyalty/adjust";
import { adjustDelta } from "@/lib/loyalty/adjust-limits";

export const runtime = "nodejs";

const REFUSALS: Record<AdjustRefusal, string> = {
  belowZero: "apiErr.adjustBelowZero",
  aboveGoal: "apiErr.adjustAboveGoal",
};

// POST /api/loyalty/adjust  { code, delta, reason } — add or take back one to
// three stamps on a diner's card, with a reason (backlog 115).
//
// Owner, manager or Support: a complaint ("the till missed my visit") is
// Support's to resolve. Never the floor, which stamps against a sale. Every
// change is a signed row with who and why, and a line in the activity log.
export async function POST(req: NextRequest) {
  const actor = await actingCardKeeper();
  if (!actor) return await apiError("apiErr.forbidden", 403);

  const body = await jsonBody<{ code?: unknown; delta?: unknown; reason?: unknown }>(req);
  const code = typeof body?.code === "string" ? normalizeCode(body.code) : null;
  if (!code) return await apiError("rewards.invalid", 400);
  const delta = adjustDelta(body?.delta);
  if (delta === null) return await apiError("apiErr.invalidRequest", 400);
  const reason = adjustReason(body?.reason);
  if (reason === null) return await apiError("apiErr.adjustReason", 400);

  const plan = await getPlan(actor.restaurantId);
  if (!(await loyaltyOn(actor.restaurantId, plan?.limits ?? null))) {
    return await apiError("apiErr.loyaltyOff", 409);
  }

  const result = await adjustStamps(actor.restaurantId, code, actor.email, delta, reason);
  if ("refused" in result) return await apiError(REFUSALS[result.refused], 409);
  if ("error" in result) {
    return result.error === "notHere"
      ? await apiError("apiErr.loyaltyNotHere", 404)
      : await apiError("apiErr.generic", 500);
  }

  await logEvent({
    restaurantId: actor.restaurantId,
    actor: actor.email,
    entity: "loyalty",
    action: "adjusted",
    detail: logDetail({
      card: code.slice(0, 4),
      visits: result.standing.visits,
      goal: result.standing.goal,
      note: `${delta > 0 ? "+" : ""}${delta} · ${reason}`,
    }),
  });
  return NextResponse.json(result);
}
