import type { NextRequest } from "next/server";
import { validCfdiText } from "@/lib/cfdi-fields";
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
    const to = body?.to;
    if (!requestId || (to !== "in_progress" && to !== "issued" && to !== "rejected")) {
      return facturasOutcome("invalid");
    }
    const reason = to === "rejected" && typeof body?.reason === "string" ? body?.reason.trim() : null;
    if (to === "rejected" && (!reason || !validCfdiText(reason, 500) || Array.from(reason).length < 3)) {
      return facturasOutcome("invalid");
    }
    const uuid = to === "issued" ? canonicalUuid(body?.cfdiUuid) : null;
    if (to === "issued" && !uuid) return facturasOutcome("invalid");

    const { data, error } = await db.rpc("cfdi_transition_v1", {
      p_request: requestId, p_restaurant: restaurant.id, p_actor_user: userId,
      p_to: to, p_reason: reason, p_cfdi_uuid: uuid,
    });
    return facturasOutcome(error ? null : data);
  });
}
