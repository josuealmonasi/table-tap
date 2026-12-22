import type { NextRequest } from "next/server";
import { matchedOrderIds } from "@/lib/facturas/match";
import { facturasOutcome, withFacturasStaff } from "@/lib/facturas/staff";
import { jsonBody } from "@/lib/json-body";
import { canonicalUuid } from "@/lib/uuid";

// POST /api/facturas/staff/match { requestId, codes, refs }
//
// `refs` are the choices the request's page offered for `codes`, never order ids.
export async function POST(req: NextRequest): Promise<Response> {
  return withFacturasStaff(req, async staff => {
    const { db, restaurant, userId } = staff;
    if (req.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
      return facturasOutcome("invalid");
    }
    const body = await jsonBody<Record<string, unknown>>(req);
    const requestId = canonicalUuid(body?.requestId);
    const codes = body?.codes;
    const refs = body?.refs;
    if (!requestId || typeof codes !== "string" || codes.length > 180 || !Array.isArray(refs)
      || refs.length < 1 || refs.length > 50 || !refs.every(ref => typeof ref === "string")) return facturasOutcome("invalid");
    const orderIds = await matchedOrderIds(staff, requestId, codes, refs);
    if (!orderIds) return facturasOutcome("not_found");

    const { data, error } = await db.rpc("cfdi_match_v1", {
      p_request: requestId, p_restaurant: restaurant.id, p_actor_user: userId, p_order_ids: orderIds,
    });
    return facturasOutcome(error ? null : data);
  });
}
