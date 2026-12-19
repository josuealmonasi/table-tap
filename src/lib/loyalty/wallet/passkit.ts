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
import { applePassToken, tokenFromHeader, tokenHash } from "./token";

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
  /** The card's current code generation, which the token was checked against. */
  credentialDigest: string;
}

const same = (a: string, b: string): boolean => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

/**
 * The pass `serial` names, when the request carries its token for the card's
 * CURRENT code: the token must be the one derived from today's credential
 * digest and the one the database holds. A pass made before the code was
 * reissued fails both (the reissue also cleared the stored hash).
 */
export async function authorizedPass(req: NextRequest, serial: string, apple: AppleWalletConfig): Promise<AuthorizedPass | null> {
  const token = tokenFromHeader(req.headers.get("authorization"));
  if (!token || !UUID.test(serial)) return null;
  const db = createAdminClient();
  const [pass, card] = await Promise.all([
    db.from("wallet_passes").select("card_id, restaurant_id, apple_token_hash, credential_digest, locale, changed_at")
      .eq("card_id", serial).maybeSingle(),
    db.from("loyalty_cards").select("credential_digest").eq("id", serial).maybeSingle(),
  ]);
  if (pass.error || card.error || !pass.data?.apple_token_hash || !card.data?.credential_digest) return null;
  const digest = card.data.credential_digest as string;
  if (pass.data.credential_digest !== digest) return null;
  if (!same(token, applePassToken(apple.tokenSecret, serial, digest))) return null;
  if (!same(tokenHash(token), pass.data.apple_token_hash as string)) return null;
  return {
    cardId: pass.data.card_id, restaurantId: pass.data.restaurant_id, locale: pass.data.locale,
    changedAt: pass.data.changed_at, tokenHash: pass.data.apple_token_hash, credentialDigest: digest,
  };
}

export const isSerial = (value: string): boolean => UUID.test(value);
