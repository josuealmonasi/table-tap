import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { jsonBody } from "@/lib/json-body";
import { clientKey, isRateLimited } from "@/lib/rate-limit";
import { stripeLiveMode } from "@/lib/diner-checkout";
import { createAdminClient } from "@/lib/supabase/admin";
import { saldoAvailable } from "@/lib/saldo/ledger";
import { openOnlineLoad } from "@/lib/saldo/loads";
import { cardAccount, isUuid, loadAmount, loadKey } from "@/lib/saldo/load-request";
import { ONLINE_RESERVATION_MINUTES, OnlineLoadRefused, onlineLoadParams, openOnlineLoadSession } from "@/lib/saldo/online-load";
import { loadRefusal } from "@/lib/saldo/route-refusal";

export const runtime = "nodejs";

const NO_STORE = { headers: { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" } };

// POST /api/saldo/load { restaurantId, code, amountCents, termsVersion, key }
//
// A diner tops up their card's saldo online. The card's code is the
// credential (a bearer card, owner decision 2026-12-08): read from the body
// only, digested at once, never logged. The load is reserved under every cap
// before Stripe is asked for anything; the Checkout page is a direct charge on
// the restaurant's connected account, bound to the attempt before its URL is
// answered. Nothing is credited here: only the signed Connect webhook or the
// recovery job credits it, once Stripe says it is paid. A retry with the same
// key answers the same page.
export async function POST(req: NextRequest) {
  // Fail closed: a route that takes a card credential must not be guessable when the limiter is down.
  if (await isRateLimited(`saldo-load:${clientKey(req)}`, 10, 60, "refuse")) return await apiError("apiErr.tooManyWait", 429);
  const body = await jsonBody<{ restaurantId?: unknown; code?: unknown; amountCents?: unknown; termsVersion?: unknown; key?: unknown }>(req);
  const amount = loadAmount(body?.amountCents);
  const key = loadKey(body?.key);
  if (!body || !isUuid(body.restaurantId)) return await apiError("apiErr.saldoCardUnknown", 404);
  if (amount === null) return await apiError("apiErr.saldoAmount", 400);
  if (!key) return await apiError("apiErr.saldoFailed", 400);
  const restaurantId = body.restaurantId;

  const db = createAdminClient();
  if (!(await saldoAvailable(db, restaurantId))) return await loadRefusal("unavailable");
  const { data: restaurant, error } = await db.from("restaurants").select("stripe_account_id, stripe_charges_enabled")
    .eq("id", restaurantId).maybeSingle();
  if (error) return await apiError("apiErr.saldoFailed", 500);
  if (!restaurant?.stripe_account_id || !restaurant.stripe_charges_enabled) return await loadRefusal("stripe_account");

  const card = await cardAccount(db, restaurantId, body.code, body.termsVersion, key);
  if (!card.ok) return await loadRefusal(card.refusal);

  const fundingId = randomUUID();
  const opened = await openOnlineLoad(db, restaurantId, {
    fundingId, accountId: card.accountId, digest: card.digest, amountCents: amount, livemode: stripeLiveMode(),
    stripeParams: onlineLoadParams({ fundingId, restaurantId, amountCents: amount, origin: req.nextUrl.origin }),
    expiresAt: new Date(Date.now() + ONLINE_RESERVATION_MINUTES * 60_000).toISOString(),
  }, key);
  if (!opened.ok) return await loadRefusal(opened.refusal);
  const funding = opened.data;
  if (funding.status === "credited") return NextResponse.json({ fundingId: funding.funding_id, status: "credited", folio: funding.folio }, NO_STORE);
  if (funding.status !== "pending") return await apiError("apiErr.saldoRetryChanged", 409, undefined, { refusal: "funding_settled" });

  const { stripe } = await import("@/lib/stripe");
  try {
    // Opened again under the same idempotency key on a retry: Stripe answers the same page.
    const session = await openOnlineLoadSession(db, stripe, restaurantId, funding);
    if (!session.url || session.status !== "open") return await apiError("apiErr.saldoRetryChanged", 409, undefined, { refusal: "funding_settled" });
    return NextResponse.json({ fundingId: funding.funding_id, status: "pending", url: session.url }, NO_STORE);
  } catch (err) {
    if (err instanceof OnlineLoadRefused) return await loadRefusal("stripe_account");
    console.error("saldo load: checkout could not be opened", funding.funding_id);
    return await apiError("apiErr.saldoFailed", 503);
  }
}
