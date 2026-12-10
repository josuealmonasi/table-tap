import { NextResponse, type NextRequest } from "next/server";
import { apiError } from "@/lib/api-error";
import { jsonBody } from "@/lib/json-body";
import { actingManager } from "@/lib/api-guard";
import { getPlan } from "@/lib/plan-server";
import { frozenBlocks } from "@/lib/plan-guard";
import { can } from "@/lib/plan";
import { createAdminClient } from "@/lib/supabase/admin";
import { logEvent } from "@/lib/activity-log";
import { logDetail } from "@/lib/log-detail";
import { anyWallet, configuredWallets } from "@/lib/loyalty/wallet/config";
import { invalidatePublicMenu } from "@/lib/public-menu-cache";

export const runtime = "nodejs";

// POST /api/loyalty/wallet { enabled } — Lealtad's "Tarjeta en Wallet"
// switch: whether diners may add their card to Apple Wallet or Google Wallet.
// Owner or manager, on a plan with the card, once a program exists. 404 while
// the deployment has neither wallet's credentials: the switch is not shown
// then, and a request for it must not change anything either.
export async function POST(req: NextRequest) {
  if (!anyWallet(configuredWallets())) return apiError("apiErr.notFound", 404);
  const actor = await actingManager();
  if (!actor) return apiError("apiErr.forbidden", 403);
  const frozen = await frozenBlocks(actor.restaurantId);
  if (frozen) return frozen;
  const plan = await getPlan(actor.restaurantId);
  if (!plan || !can(plan.limits, "loyalty")) return apiError("apiErr.loyaltyPlan", 403);

  const body = await jsonBody<{ enabled?: unknown }>(req);
  if (typeof body?.enabled !== "boolean") return apiError("apiErr.invalidRequest", 400);
  const { data, error } = await createAdminClient().from("loyalty_programs")
    .update({ wallet_enabled: body.enabled, updated_at: new Date().toISOString() })
    .eq("restaurant_id", actor.restaurantId).select("restaurant_id");
  // The menu does not show the switch, but every writer of the program clears it.
  invalidatePublicMenu(actor.restaurantId);
  if (error) {
    console.error("wallet switch save failed");
    return apiError("apiErr.generic", 500);
  }
  if (!data?.length) return apiError("apiErr.loyaltyOff", 409);
  await logEvent({
    restaurantId: actor.restaurantId,
    actor: actor.email,
    entity: "loyalty",
    action: "updated",
    detail: logDetail({ wallet: body.enabled ? "on" : "off" }),
  });
  return NextResponse.json({ ok: true, enabled: body.enabled });
}
