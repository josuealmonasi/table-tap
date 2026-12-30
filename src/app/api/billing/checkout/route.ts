import { NextRequest, NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { jsonBody } from "@/lib/json-body";
import { actingOwner } from "@/lib/api-guard";
import { isSelfServe, readPlanName } from "@/lib/billing";
import { startRestaurantBilling } from "@/lib/billing-checkout";
import { billingFailure } from "@/lib/billing-operation";
import { readInterval } from "@/lib/plan-interval";
import { createAdminClient } from "@/lib/supabase/admin";
import { siteOrigin } from "@/lib/site-origin";

export const runtime = "nodejs";

// POST /api/billing/checkout — the owner subscribes to a tier.
//
// Only the owner: a manager runs the restaurant, but the card is the owner's
// decision. The plan is re-read from our own catalogue rather than trusted
// from the request, so a doctored body can't buy Casa at Servicio's price.
export async function POST(req: NextRequest): Promise<NextResponse> {
  const actor = await actingOwner();
  if (!actor) return await apiError("apiErr.forbidden", 403);
  const body = await jsonBody<{ plan?: unknown; founding?: unknown; shownCents?: unknown; interval?: unknown }>(req);
  if (!body) return await apiError("apiErr.invalidRequest", 400);
  const plan = readPlanName(body.plan);
  if (!plan || !isSelfServe(plan)) return await apiError("apiErr.pickPlan", 400);
  const interval = readInterval(body.interval);
  if (!interval) return await apiError("apiErr.invalidRequest", 400);
  try {
    const origin = siteOrigin(req);
    return NextResponse.json(await startRestaurantBilling(createAdminClient(), actor, plan, origin, {
      founding: body.founding, shownCents: body.shownCents, interval,
    }));
  } catch (err) {
    return await billingFailure(err);
  }
}
