import type { NextRequest } from "next/server";
import { facturasOutcome, withFacturasStaff } from "@/lib/facturas/staff";
import { jsonBody } from "@/lib/json-body";
import { canonicalUuid } from "@/lib/uuid";

export async function POST(req: NextRequest): Promise<Response> {
  return withFacturasStaff(req, async ({ db, restaurant, userId }) => {
    if (req.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
      return facturasOutcome("invalid");
    }
    const body = await jsonBody<Record<string, unknown>>(req);
    const requestId = canonicalUuid(body?.requestId);
    const ids = body?.orderIds;
    if (!requestId || !Array.isArray(ids) || ids.length < 1 || ids.length > 50) return facturasOutcome("invalid");
    const orderIds = ids.map(canonicalUuid);
    if (orderIds.some(id => id === null)) return facturasOutcome("invalid");

    const { data, error } = await db.rpc("cfdi_match_v1", {
      p_request: requestId, p_restaurant: restaurant.id, p_actor_user: userId, p_order_ids: orderIds,
    });
    return facturasOutcome(error ? null : data);
  });
}
