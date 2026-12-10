import { NextResponse, type NextRequest } from "next/server";
import { clientKey, isRateLimited } from "@/lib/rate-limit";
import { isLocale } from "@/lib/i18n";
import { siteOrigin } from "@/lib/site-origin";
import { walletOrigin } from "@/lib/loyalty/wallet/config";
import { loadWalletCard, passImages } from "@/lib/loyalty/wallet/card";
import { applePassToken } from "@/lib/loyalty/wallet/token";
import { buildApplePass } from "@/lib/loyalty/wallet/apple-pass";
import { signerFromP12 } from "@/lib/loyalty/wallet/signing";
import { authorizedPass, passkitConfig, status } from "@/lib/loyalty/wallet/passkit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Params {
  params: Promise<{ passType: string; serial: string }>;
}

// GET /api/passkit/v1/passes/{passType}/{serial} — the latest version of a
// pass, for the phone holding its token. Always the whole pass (no 304): it
// is a few kilobytes and only asked for after a push. A pass already in a
// wallet keeps updating while Apple is configured, even if the restaurant
// later turns the switch off, so it never carries a stale code.
export async function GET(req: NextRequest, { params }: Params) {
  const { passType, serial } = await params;
  const apple = passkitConfig(passType);
  if (apple instanceof NextResponse) return apple;
  if (await isRateLimited(`passkit:${clientKey(req)}`, 120, 60, "refuse")) return status(429);
  const pass = await authorizedPass(req, serial);
  if (!pass) return status(401);
  try {
    const origin = walletOrigin(siteOrigin(req));
    const card = await loadWalletCard(pass.restaurantId, pass.cardId, isLocale(pass.locale) ? pass.locale : "es", origin);
    if (!card) return status(404);
    const bytes = buildApplePass(card, apple, applePassToken(apple.tokenSecret, pass.cardId),
      await passImages(origin), signerFromP12(apple.p12, apple.p12Password, apple.wwdrPem));
    return new NextResponse(new Uint8Array(bytes), {
      headers: {
        "Content-Type": "application/vnd.apple.pkpass",
        "Last-Modified": new Date(pass.changedAt).toUTCString(),
        "Cache-Control": "no-store",
      },
    });
  } catch {
    console.error("apple wallet pass update failed");
    return status(500);
  }
}
