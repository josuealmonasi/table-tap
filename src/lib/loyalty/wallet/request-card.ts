// ============================================================================
// The card a "add to wallet" request is about, and how such a request fails.
//
// SERVER-ONLY. The card comes from its HttpOnly handle — the rewards page's
// view handle (`?view=`, cookie on /api/rewards) or the phone's own device
// handle (`?device=<restaurant>`) — never from a code in the URL: the code is
// a payment credential and URLs end up in logs and histories.
// ============================================================================
import { NextResponse, type NextRequest } from "next/server";
import { apiError } from "@/lib/api-error";
import { createAdminClient } from "@/lib/supabase/admin";
import { readCardView, readDeviceCard } from "@/lib/loyalty/card-handles";

export interface RequestedCard {
  id: string;
  restaurantId: string;
}

export async function cardFromHandle(req: NextRequest): Promise<RequestedCard | null> {
  const view = req.nextUrl.searchParams.get("view");
  const device = req.nextUrl.searchParams.get("device");
  const handle = view ? await readCardView(req, view) : device ? await readDeviceCard(req, device) : null;
  if (!handle) return null;
  let query = createAdminClient().from("loyalty_cards").select("id, restaurant_id")
    .eq("id", handle.id).eq("credential_digest", handle.digest);
  if (!view && device) query = query.eq("restaurant_id", device);
  const { data, error } = await query.maybeSingle();
  return error || !data ? null : { id: data.id, restaurantId: data.restaurant_id };
}

/** Where the rewards page reopens the same card, by its handle only. */
function backToCard(req: NextRequest): string {
  const view = req.nextUrl.searchParams.get("view");
  const device = req.nextUrl.searchParams.get("device");
  const fragment = view && /^[a-f0-9]{32}$/.test(view) ? `#v=${view}`
    : device && /^[0-9a-f-]{36}$/i.test(device) ? `#device=${device}` : "";
  return `/rewards?wallet=failed${fragment}`;
}

/**
 * A refusal once the wallet is configured. A diner who tapped the button is
 * navigating, so they are sent back to their card, which says the pass could
 * not be made; a script gets the message as JSON.
 */
export async function walletFailed(req: NextRequest, status: number): Promise<NextResponse> {
  if ((req.headers.get("accept") ?? "").includes("text/html")) {
    return NextResponse.redirect(new URL(backToCard(req), req.url), {
      status: 303, headers: { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
    });
  }
  return apiError("wallet.failed", status);
}
