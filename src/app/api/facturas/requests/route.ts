import type { NextRequest } from "next/server";
import { cfdiError, cfdiJson } from "@/lib/cfdi-response";
import { cfdiSubmitArgs } from "@/lib/cfdi-submit";
import { readFacturaIntake } from "@/lib/facturas/intake";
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
    const body = await jsonBody<Record<string, unknown>>(req);
    const args = cfdiSubmitArgs(body);
    if (!args) return cfdiError("apiErr.facturas.invalid", 400);
    // Counted apart: anybody can type a manual request, and those must not use up
    // what customers holding a signed ticket need.
    if (await isRateLimited(`cfdi-submit-${args.p_source}:${args.p_restaurant}`, REQUESTS_PER_RESTAURANT, 900, "refuse")) {
      return cfdiError("apiErr.tooManyRequests", 429);
    }

    const db = createAdminClient();
    // A form opened before the restaurant switched requests off.
    if ((await readFacturaIntake(db, args.p_restaurant))?.open === false) return cfdiError("apiErr.facturas.elsewhere", 409);
    const { data, error } = await db.rpc("cfdi_submit_v1", {
      p_restaurant: args.p_restaurant, p_source: args.p_source, p_order_ids: args.p_order_ids,
      p_folio: args.p_folio, p_purchase_date: args.p_purchase_date, p_amount: args.p_amount,
      p_currency: args.p_currency, p_rfc: args.p_rfc, p_legal_name: args.p_legal_name,
      p_fiscal_cp: args.p_fiscal_cp, p_regimen: args.p_regimen, p_uso: args.p_uso,
      p_email: args.p_email, p_locale: args.p_locale, p_actor: args.p_actor,
      p_staff_user: null,
    });
    if (error) return cfdiError("apiErr.generic", 503);
    // Only a verified ticket holder can ask for a distinct replay outcome.
    const reportStatus = body?.reportStatus === true;
    switch (data?.status) {
      case "created":
      case "needs_review":
        return cfdiJson({ ok: true });
      case "claimed":
        return cfdiJson(reportStatus && args.p_source === "ticket" ? { ok: true, status: "claimed" } : { ok: true });
      case "not_found":
        return args.p_source === "manual" ? cfdiJson({ ok: true }) : cfdiError("apiErr.facturas.notFound", 404);
      case "not_settled":
        return args.p_source === "manual" ? cfdiJson({ ok: true }) : cfdiError("apiErr.facturas.notSettled", 409);
      case "closed":
        return cfdiError("apiErr.facturas.closed", 409, reportStatus ? "closed" : undefined);
      case "invalid":
        return cfdiError("apiErr.facturas.invalid", 400);
      default:
        return cfdiError("apiErr.generic", 503);
    }
  } catch {
    return cfdiError("apiErr.generic", 503);
  }
}
