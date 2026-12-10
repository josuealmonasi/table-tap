import { NextResponse, type NextRequest } from "next/server";
import { jsonBody } from "@/lib/json-body";
import { appleWalletConfig } from "@/lib/loyalty/wallet/config";
import { clientKey, isRateLimited } from "@/lib/rate-limit";
import { status } from "@/lib/loyalty/wallet/passkit";

export const runtime = "nodejs";

// POST /api/passkit/v1/log { logs: [...] } — the phone reporting a problem
// with our web service. Counted, never echoed: a message can quote a URL or a
// header. 404 while Apple is unconfigured.
export async function POST(req: NextRequest) {
  if (!appleWalletConfig()) return status(404);
  if (await isRateLimited(`passkit-log:${clientKey(req)}`, 30, 60, "refuse")) return status(429);
  const body = await jsonBody<{ logs?: unknown }>(req);
  const count = Array.isArray(body?.logs) ? body.logs.length : 0;
  if (count) console.warn(`apple wallet reported ${Math.min(count, 100)} web service problem(s)`);
  return NextResponse.json({}, { headers: { "Cache-Control": "no-store" } });
}
