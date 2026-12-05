import { NextResponse, type NextRequest } from "next/server";
import { apiError } from "@/lib/api-error";
import { validToken } from "@/lib/digest-recipients";
import { jsonBody } from "@/lib/json-body";
import { createAdminClient } from "@/lib/supabase/admin";
import { applyStockEmailLink } from "./recipients";

export async function stockEmailLinkPost(req: NextRequest, kind: "confirm" | "stop"): Promise<NextResponse> {
  // RFC 8058 form POSTs use the URL token; the page button uses JSON.
  const fromQuery = kind === "stop" ? req.nextUrl.searchParams.get("t") : null;
  if (fromQuery !== null) {
    const form = await req.formData().catch(() => null);
    if (form?.get("List-Unsubscribe") !== "One-Click") return apiError("apiErr.invalidRequest", 400);
  }
  const token = fromQuery ?? (await jsonBody<{ token?: unknown }>(req))?.token;
  if (!validToken(token)) return apiError("apiErr.notFound", 404);
  try {
    const restaurant = await applyStockEmailLink(createAdminClient(), kind, token);
    if (restaurant === null) return apiError("apiErr.notFound", 404);
    return NextResponse.json({ ok: true, restaurant });
  } catch {
    return apiError("apiErr.generic", 503);
  }
}
