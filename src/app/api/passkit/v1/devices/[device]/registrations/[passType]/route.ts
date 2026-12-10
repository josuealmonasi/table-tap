import { NextResponse, type NextRequest } from "next/server";
import { clientKey, isRateLimited } from "@/lib/rate-limit";
import { createAdminClient } from "@/lib/supabase/admin";
import { DEVICE_ID, passkitConfig, status } from "@/lib/loyalty/wallet/passkit";

export const runtime = "nodejs";

interface Params {
  params: Promise<{ device: string; passType: string }>;
}

// GET /api/passkit/v1/devices/{device}/registrations/{passType}?passesUpdatedSince=<tag>
// — after a push, which of this device's passes changed. The tag is the
// newest change in milliseconds since the epoch, as this route last sent it.
// 204 when nothing changed. 404 while Apple is unconfigured.
export async function GET(req: NextRequest, { params }: Params) {
  const { device, passType } = await params;
  const apple = passkitConfig(passType);
  if (apple instanceof NextResponse) return apple;
  if (await isRateLimited(`passkit:${clientKey(req)}`, 120, 60, "refuse")) return status(429);
  if (!DEVICE_ID.test(device)) return status(404);
  // Apple sends no token here (its spec), so each device library id gets its
  // own ceiling too, beside the one per address.
  if (await isRateLimited(`passkit-device:${device}`, 30, 60, "refuse")) return status(429);
  const tag = req.nextUrl.searchParams.get("passesUpdatedSince");
  const since = tag && /^\d{1,15}$/.test(tag) ? new Date(Number(tag)).toISOString() : null;
  const { data, error } = await createAdminClient().rpc("wallet_updated_serials_v1", { p_device: device, p_since: since });
  if (error) return status(500);
  const rows = (data ?? []) as { card_id: string; changed_at: string }[];
  if (!rows.length) return status(204);
  const lastUpdated = Math.max(...rows.map(r => new Date(r.changed_at).getTime()));
  return NextResponse.json(
    { serialNumbers: rows.map(r => r.card_id), lastUpdated: String(lastUpdated) },
    { headers: { "Cache-Control": "no-store" } },
  );
}
