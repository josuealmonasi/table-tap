import { NextRequest, NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { actingCounter } from "@/lib/api-guard";
import { jsonBody } from "@/lib/json-body";
import { deskPickups, pickupOutcomes } from "@/lib/pickup-desk-server";
import { HANDOFF_REFUSAL, handOverPickup, normalRef } from "@/lib/pickup-handoff";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * GET /api/pickups — the paid pickups still to hand over, for the counter:
 * owner, manager or cashier. `?orders=a,b` answers instead how those pickups
 * ended, for history. No plan check: accepted orders stay reachable after a
 * downgrade or a subscription lock. Never the customer's contact.
 */
export async function GET(req: NextRequest): Promise<NextResponse> {
  const actor = await actingCounter();
  if (!actor) return await apiError("apiErr.forbidden", 403);
  const asked = req.nextUrl.searchParams.get("orders");
  try {
    if (asked !== null) {
      const ids = asked.split(",").filter(id => UUID.test(id));
      if (ids.length === 0 || ids.length > 50) return await apiError("apiErr.invalidRequest", 400);
      return NextResponse.json({ outcomes: await pickupOutcomes(actor.restaurantId, ids) });
    }
    return NextResponse.json({ pickups: await deskPickups(actor.restaurantId) });
  } catch {
    return await apiError("apiErr.verifyOrders", 503);
  }
}

/**
 * POST /api/pickups — { ref }: the customer read out this reference and took
 * the order. The database decides under the money lock and the order's row
 * lock (hand_over_pickup_v1): only a ready, paid pickup, never twice, never
 * one a refund or a no-show already settled. A repeat answers as done.
 */
export async function POST(req: NextRequest): Promise<NextResponse> {
  const actor = await actingCounter();
  if (!actor) return await apiError("apiErr.forbidden", 403);
  const body = await jsonBody<{ ref?: unknown }>(req);
  const ref = normalRef(body?.ref);
  if (!ref) return await apiError("apiErr.invalidRequest", 400);
  try {
    const result = await handOverPickup(actor.restaurantId, actor.userId, actor.email, ref);
    if (result.outcome === "handed") {
      return NextResponse.json({ ok: true, orderId: result.orderId, ref: result.ref, replay: result.replay === true });
    }
    const [key, status] = HANDOFF_REFUSAL[result.outcome] ?? ["apiErr.verifyOrders", 503];
    return await apiError(key, status);
  } catch {
    return await apiError("apiErr.verifyOrders", 503);
  }
}
