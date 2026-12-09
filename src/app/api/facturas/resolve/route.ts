import type { NextRequest } from "next/server";
import { readCfdiPurchase } from "@/lib/cfdi-purchase";
import { cfdiError, cfdiJson } from "@/lib/cfdi-response";
import { verifyCfdiTicketToken } from "@/lib/cfdi-ticket-token";
import { jsonBody } from "@/lib/json-body";
import { clientKey, isRateLimited } from "@/lib/rate-limit";
import { createAdminClient } from "@/lib/supabase/admin";

export const runtime = "nodejs";

export async function POST(req: NextRequest): Promise<Response> {
  if (await isRateLimited(`cfdi-resolve:${clientKey(req)}`, 30, 60, "refuse")) {
    return cfdiError("apiErr.tooManyRequests", 429);
  }

  try {
    const body = await jsonBody<{ ticketToken?: unknown }>(req);
    const ticket = verifyCfdiTicketToken(body?.ticketToken);
    if (!ticket) return cfdiError("apiErr.facturas.invalid", 400);
    const result = await readCfdiPurchase(createAdminClient(), ticket);
    switch (result.status) {
      case "resolved": return cfdiJson(result.purchase);
      case "not_found": return cfdiError("apiErr.facturas.notFound", 404);
      case "not_settled": return cfdiError("apiErr.facturas.notSettled", 409);
    }
  } catch {
    return cfdiError("apiErr.generic", 503);
  }
}
