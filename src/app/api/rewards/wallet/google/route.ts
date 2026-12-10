import { NextResponse, type NextRequest } from "next/server";
import { apiError } from "@/lib/api-error";
import { getLocale } from "@/lib/i18n/server";
import { siteOrigin } from "@/lib/site-origin";
import { createAdminClient } from "@/lib/supabase/admin";
import { googleWalletConfig, walletOrigin } from "@/lib/loyalty/wallet/config";
import { loadWalletCard, walletSwitchOn } from "@/lib/loyalty/wallet/card";
import { cardFromHandle, walletFailed } from "@/lib/loyalty/wallet/request-card";
import { clientKey, isRateLimited } from "@/lib/rate-limit";
import { googleObjectId, googleSaveUrl } from "@/lib/loyalty/wallet/google-pass";
import { writeGoogleCard } from "@/lib/loyalty/wallet/google-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/rewards/wallet/google?view=<handle> (or ?device=<restaurant>) —
// writes the card's loyalty object to Google, then sends the phone to the
// "Add to Google Wallet" link, whose JWT names the object by id only. 404 with
// no route behaviour at all while a Google variable is missing.
export async function GET(req: NextRequest) {
  const google = googleWalletConfig();
  if (!google) return apiError("apiErr.notFound", 404);
  if (await isRateLimited(`wallet-google:${clientKey(req)}`, 20, 60, "refuse")) return apiError("apiErr.tooManyWait", 429);
  const card = await cardFromHandle(req);
  if (!card || !(await walletSwitchOn(card.restaurantId))) return walletFailed(req, 404);
  try {
    const origin = walletOrigin(siteOrigin(req));
    const pass = await loadWalletCard(card.restaurantId, card.id, await getLocale(), origin);
    if (!pass) return walletFailed(req, 404);
    await writeGoogleCard(google, pass);
    const { data: issued, error } = await createAdminClient().rpc("wallet_pass_issue_v1", {
      p_restaurant: card.restaurantId, p_card: card.id, p_apple_token_hash: null, p_google: true, p_locale: pass.locale,
    });
    if (error || issued !== true) throw new Error("pass not recorded");
    const url = await googleSaveUrl(google, googleObjectId(google.issuerId, card.id), origin);
    return NextResponse.redirect(url, { status: 303, headers: { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });
  } catch {
    console.error("google wallet pass failed");
    return walletFailed(req, 500);
  }
}
