// ============================================================================
// Apple's pass web service (`/api/passkit/v1/…`): shared checks.
//
// SERVER-ONLY. Apple calls these from the phone, without cookies; a pass
// proves itself with `Authorization: ApplePass <token>`, compared as a hash
// with `wallet_passes.apple_token_hash`. Every route is 404 while Apple Wallet
// is unconfigured, and for any pass type that is not ours.
// ============================================================================
import { timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { appleWalletConfig, type AppleWalletConfig } from "./config";
import { tokenFromHeader, tokenHash } from "./token";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const DEVICE_ID = /^[A-Za-z0-9._-]{1,128}$/;

/** An empty answer with a status: Apple reads the code, never a body. */
export const status = (code: number): NextResponse => new NextResponse(null, { status: code, headers: { "Cache-Control": "no-store" } });

/** Apple's config when this request is for our pass type; else the 404 to return. */
export function passkitConfig(passType: string): AppleWalletConfig | NextResponse {
  const apple = appleWalletConfig();
  return apple && passType === apple.passTypeId ? apple : status(404);
}

export interface AuthorizedPass {
  cardId: string;
  restaurantId: string;
  locale: string;
  changedAt: string;
  tokenHash: string;
}

/** The pass `serial` names, when the request carries its token. */
export async function authorizedPass(req: NextRequest, serial: string): Promise<AuthorizedPass | null> {
  const token = tokenFromHeader(req.headers.get("authorization"));
  if (!token || !UUID.test(serial)) return null;
  const { data, error } = await createAdminClient().from("wallet_passes")
    .select("card_id, restaurant_id, apple_token_hash, locale, changed_at").eq("card_id", serial).maybeSingle();
  if (error || !data?.apple_token_hash) return null;
  const given = Buffer.from(tokenHash(token));
  const stored = Buffer.from(data.apple_token_hash as string);
  if (given.length !== stored.length || !timingSafeEqual(given, stored)) return null;
  return {
    cardId: data.card_id, restaurantId: data.restaurant_id, locale: data.locale,
    changedAt: data.changed_at, tokenHash: data.apple_token_hash,
  };
}

export const isSerial = (value: string): boolean => UUID.test(value);
