import { NextRequest, NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { actingOwner } from "@/lib/api-guard";
import { jsonBody } from "@/lib/json-body";
import { clientKey, isRateLimited } from "@/lib/rate-limit";
import { readCaps } from "@/lib/saldo/caps";
import { configureSaldo } from "@/lib/saldo/controls";
import { loadKey } from "@/lib/saldo/load-request";
import { saldoPilotAllows } from "@/lib/saldo/pilot";
import { createAdminClient } from "@/lib/supabase/admin";

export const runtime = "nodejs";

// POST /api/saldo/settings { enabled, caps?, key } — the owner's Saldo switch and
// limits. Switching on needs the pilot list; switching off never does.
export async function POST(req: NextRequest): Promise<NextResponse> {
  const owner = await actingOwner();
  if (!owner) return await apiError("apiErr.forbidden", 403);
  if (await isRateLimited(`saldo-settings:${clientKey(req)}`, 20, 60, "refuse")) return await apiError("apiErr.tooManyWait", 429);
  const body = await jsonBody<Record<string, unknown>>(req);
  const key = loadKey(body?.key);
  if (!body || typeof body.enabled !== "boolean" || !key) return await apiError("apiErr.invalidRequest", 400);
  const caps = body.caps === undefined ? null : readCaps(body.caps);
  if (body.caps !== undefined && !caps) return await apiError("apiErr.saldoSettingsCaps", 400);

  const db = createAdminClient();
  if (body.enabled && !saldoPilotAllows(owner.restaurantId)) {
    // Already on: its limits can still change after it leaves the list.
    const now = await db.from("saldo_settings").select("enabled").eq("restaurant_id", owner.restaurantId).maybeSingle();
    if (now.error) return await apiError("apiErr.saldoSettingsFailed", 500);
    if (!now.data?.enabled) return await apiError("apiErr.saldoSettingsPilot", 409);
  }
  const saved = await configureSaldo(db, owner.restaurantId, owner.userId, body.enabled, caps, key);
  if (saved.ok) return NextResponse.json({ settings: saved.data.settings });
  if (saved.refusal === "role") return await apiError("apiErr.forbidden", 403);
  if (saved.refusal === "plan") return await apiError("apiErr.saldoSettingsPlan", 409);
  if (saved.refusal === "caps") return await apiError("apiErr.saldoSettingsCaps", 400);
  console.error("saldo settings not saved", owner.restaurantId, saved.refusal ?? saved.error);
  return await apiError("apiErr.saldoSettingsFailed", 500);
}
