import { NextResponse, type NextRequest } from "next/server";
import { apiError } from "@/lib/api-error";
import { getLocale } from "@/lib/i18n/server";
import { siteOrigin } from "@/lib/site-origin";
import { createAdminClient } from "@/lib/supabase/admin";
import { appleWalletConfig, walletOrigin } from "@/lib/loyalty/wallet/config";
import { loadWalletCard, passImages, walletSwitchOn } from "@/lib/loyalty/wallet/card";
import { cardFromHandle, walletFailed } from "@/lib/loyalty/wallet/request-card";
import { clientKey, isRateLimited } from "@/lib/rate-limit";
import { applePassToken, tokenHash } from "@/lib/loyalty/wallet/token";
import { buildApplePass } from "@/lib/loyalty/wallet/apple-pass";
import { signerFromP12 } from "@/lib/loyalty/wallet/signing";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/rewards/wallet/apple?view=<handle> (or ?device=<restaurant>) — the
// diner's card as a signed .pkpass. 404 with no route behaviour at all while
// any Apple variable is missing; then only for a card of a restaurant whose
// plan, program and "Tarjeta en Wallet" switch allow it.
export async function GET(req: NextRequest) {
  const apple = appleWalletConfig();
  if (!apple) return apiError("apiErr.notFound", 404);
  if (await isRateLimited(`wallet-apple:${clientKey(req)}`, 20, 60, "refuse")) return apiError("apiErr.tooManyWait", 429);
  const card = await cardFromHandle(req);
  if (!card || !(await walletSwitchOn(card.restaurantId))) return walletFailed(req, 404);
  try {
    const origin = walletOrigin(siteOrigin(req));
    const pass = await loadWalletCard(card.restaurantId, card.id, await getLocale(), origin);
    if (!pass) return walletFailed(req, 404);
    const token = applePassToken(apple.tokenSecret, card.id, pass.credentialDigest);
    const { data: generation, error } = await createAdminClient().rpc("wallet_pass_issue_v1", {
      p_restaurant: card.restaurantId, p_card: card.id, p_digest: pass.credentialDigest,
      p_apple_token_hash: tokenHash(token), p_google: false, p_locale: pass.locale,
    });
    if (error || typeof generation !== "number") throw new Error("pass not recorded");
    const bytes = buildApplePass(pass, apple, token, await passImages(origin), signerFromP12(apple.p12, apple.p12Password, apple.wwdrPem));
    return new NextResponse(new Uint8Array(bytes), {
      headers: {
        "Content-Type": "application/vnd.apple.pkpass",
        "Content-Disposition": 'attachment; filename="tarjeta.pkpass"',
        "Cache-Control": "no-store",
      },
    });
  } catch {
    console.error("apple wallet pass failed");
    return walletFailed(req, 500);
  }
}
