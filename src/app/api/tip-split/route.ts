import { NextRequest, NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { jsonBody } from "@/lib/json-body";
import { actingManagerWithRestaurant } from "@/lib/api-guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { uuidOf } from "@/lib/costs/guard";
import { logEvent } from "@/lib/activity-log";
import { logDetail } from "@/lib/log-detail";
import { isTipPeriod, MAX_TIP_SHIFTS, TIP_BASES, tipSharesOf, type TipBasis } from "@/lib/tip-split";

export const runtime = "nodejs";

// POST /api/tip-split — shares the tips of closed shifts.
//
// { shiftIds, period, basis, shares: [{ userId | name, units }], poolCents, replaces, ref }
//
// Owner or manager. The database recomputes the pool under the money lock and
// refuses when it is not the one the manager saw, or when somebody else shared
// it first: nobody signs for a figure that moved. It records what each person
// is owed; no money leaves the drawer here.
export async function POST(req: NextRequest) {
  const found = await actingManagerWithRestaurant();
  if (!found) return await apiError("apiErr.forbidden", 403);
  const { actor, userId } = found;
  const body = await jsonBody<{ shiftIds?: unknown; period?: unknown; basis?: unknown; shares?: unknown; poolCents?: unknown; replaces?: unknown; ref?: unknown }>(req);
  const shiftIds = Array.isArray(body?.shiftIds) && body.shiftIds.length <= MAX_TIP_SHIFTS ? body.shiftIds.map(uuidOf) : [];
  const period = body?.period;
  const ref = uuidOf(body?.ref);
  const shares = tipSharesOf(body?.shares);
  const basis = TIP_BASES.find(b => b === body?.basis) as TipBasis | undefined;
  const pool = body?.poolCents;
  const replaces = body?.replaces == null ? null : uuidOf(body.replaces);
  if (shiftIds.length === 0 || shiftIds.includes(null) || !isTipPeriod(period) || !ref || !shares || !basis || typeof pool !== "number" || !Number.isSafeInteger(pool) || pool <= 0
    || (body?.replaces != null && !replaces)) {
    return await apiError("apiErr.invalidRequest", 400);
  }

  const { data, error } = await createAdminClient().rpc("save_tip_split_v1", {
    p_restaurant: actor.restaurantId, p_shifts: shiftIds, p_period: period, p_actor: userId, p_actor_email: actor.email,
    p_basis: basis, p_shares: shares, p_pool_cents: pool, p_replaces: replaces, p_ref: ref,
  });
  if (error) {
    const reason = /tip_split_refused:(\w+)/.exec(error.message)?.[1];
    if (reason === "role") return await apiError("apiErr.forbidden", 403);
    if (reason === "person") return await apiError("apiErr.tipSplitPerson", 409);
    if (reason === "shift") return await apiError("apiErr.notFound", 404);
    if (reason === "ref") return await apiError("apiErr.retryConflict", 409);
    if (reason === "shares") return await apiError("apiErr.invalidRequest", 400);
    return await apiError("apiErr.generic", 500);
  }
  if (data?.outcome !== "saved") return await apiError("apiErr.tipSplitChanged", 409);
  if (!data.replayed) {
    await logEvent({
      restaurantId: actor.restaurantId, actor: actor.email, entity: "cash", action: "tips_split",
      detail: logDetail({ amount: (pool / 100).toFixed(2), currency: data.currency }),
    });
  }
  return NextResponse.json({ ok: true, id: data.id });
}
