import type { NextRequest } from "next/server";
import { cfdiError, cfdiJson } from "@/lib/cfdi-response";
import { cfdiSubmitArgs } from "@/lib/cfdi-submit";
import { jsonBody } from "@/lib/json-body";
import { isRateLimited, isRoomLimited } from "@/lib/rate-limit";
import { createAdminClient } from "@/lib/supabase/admin";

export const runtime = "nodejs";

const REQUESTS_PER_RESTAURANT = 100;

export async function POST(req: NextRequest): Promise<Response> {
  if (await isRoomLimited(req, "cfdi-submit", 5, 900, "refuse")) {
    return cfdiError("apiErr.tooManyRequests", 429);
  }

  try {
    const args = cfdiSubmitArgs(await jsonBody<Record<string, unknown>>(req));
    if (!args) return cfdiError("apiErr.facturas.invalid", 400);
    if (await isRateLimited(`cfdi-submit-restaurant:${args.p_restaurant}`, REQUESTS_PER_RESTAURANT, 900, "refuse")) {
      return cfdiError("apiErr.tooManyRequests", 429);
    }

    const { data, error } = await createAdminClient().rpc("cfdi_submit_v1", args);
    if (error) return cfdiError("apiErr.generic", 503);
    switch (data?.status) {
      case "created":
      case "claimed":
        return cfdiJson({ ok: true });
      case "not_found":
        return args.p_source === "manual" ? cfdiJson({ ok: true }) : cfdiError("apiErr.facturas.notFound", 404);
      case "not_settled":
        return args.p_source === "manual" ? cfdiJson({ ok: true }) : cfdiError("apiErr.facturas.notSettled", 409);
      case "closed":
        return cfdiError("apiErr.facturas.closed", 409);
      case "invalid":
        return cfdiError("apiErr.facturas.invalid", 400);
      default:
        return cfdiError("apiErr.generic", 503);
    }
  } catch {
    return cfdiError("apiErr.generic", 503);
  }
}
