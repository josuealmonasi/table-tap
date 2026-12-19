import { NextResponse, type NextRequest } from "next/server";
import { clientKey, isRateLimited } from "@/lib/rate-limit";
import { createAdminClient } from "@/lib/supabase/admin";
import { jsonBody } from "@/lib/json-body";
import type { AppleWalletConfig } from "@/lib/loyalty/wallet/config";
import { authorizedPass, DEVICE_ID, passkitConfig, status } from "@/lib/loyalty/wallet/passkit";

export const runtime = "nodejs";

interface Params {
  params: Promise<{ device: string; passType: string; serial: string }>;
}

/** The pass's token hash, checked against the card's current code, or null. */
async function requestOf(req: NextRequest, apple: AppleWalletConfig, device: string, serial: string): Promise<string | null> {
  if (!DEVICE_ID.test(device)) return null;
  return (await authorizedPass(req, serial, apple))?.tokenHash ?? null;
}

// POST /api/passkit/v1/devices/{device}/registrations/{passType}/{serial}
// { pushToken } — an iPhone asks for this pass's updates. 201 registered,
// 200 already registered, 401 wrong token. 404 while Apple is unconfigured.
export async function POST(req: NextRequest, { params }: Params) {
  const { device, passType, serial } = await params;
  const apple = passkitConfig(passType);
  if (apple instanceof NextResponse) return apple;
  if (await isRateLimited(`passkit:${clientKey(req)}`, 120, 60, "refuse")) return status(429);
  const hash = await requestOf(req, apple, device, serial);
  if (!hash) return status(401);
  const body = await jsonBody<{ pushToken?: unknown }>(req);
  const pushToken = typeof body?.pushToken === "string" && /^[A-Fa-f0-9]{16,200}$/.test(body.pushToken) ? body.pushToken : null;
  if (!pushToken) return status(400);
  const { data, error } = await createAdminClient().rpc("wallet_register_device_v1", {
    p_card: serial, p_token_hash: hash, p_device: device, p_push_token: pushToken,
  });
  if (error) return status(500);
  return status(data === "created" ? 201 : data === "exists" ? 200 : data === "full" ? 403 : 401);
}

// DELETE — the iPhone no longer wants this pass's updates (it was removed).
export async function DELETE(req: NextRequest, { params }: Params) {
  const { device, passType, serial } = await params;
  const apple = passkitConfig(passType);
  if (apple instanceof NextResponse) return apple;
  if (await isRateLimited(`passkit:${clientKey(req)}`, 120, 60, "refuse")) return status(429);
  const hash = await requestOf(req, apple, device, serial);
  if (!hash) return status(401);
  const { data, error } = await createAdminClient().rpc("wallet_unregister_device_v1", {
    p_card: serial, p_token_hash: hash, p_device: device,
  });
  if (error) return status(500);
  return status(data === true ? 200 : 401);
}
