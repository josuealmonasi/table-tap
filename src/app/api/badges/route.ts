import { NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { actingStaffWithRestaurant } from "@/lib/api-guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { badgesFor } from "@/lib/badges";
import { MANAGES, SERVES } from "@/lib/membership";

export const dynamic = "force-dynamic";

/** Food on the pass. A waiter never carries a pickup out, so their count leaves pickups out. */
function readyOrders(db: ReturnType<typeof createAdminClient>, restaurantId: string, waiter: boolean) {
  const query = db.from("orders").select("id", { count: "exact", head: true })
    .eq("restaurant_id", restaurantId).eq("written_off", false).eq("status", "ready");
  return waiter ? query.eq("fulfilment", "standard") : query;
}

/**
 * GET /api/badges — what this person's sections are waiting on.
 *
 * Counted server-side and scoped to the caller's role, so a waiter is never
 * sent a number of approvals they cannot act on — the rule that decides what
 * they may see is not something a browser should be trusted to apply.
 */
export async function GET(): Promise<NextResponse> {
  const staff = await actingStaffWithRestaurant();
  if (!staff) return await apiError("apiErr.forbidden", 403);
  const { actor, restaurant, userId } = staff;

  // Switched off for the restaurant means switched off for everyone in it.
  if (restaurant.badges_enabled === false) {
    return NextResponse.json({ badges: {} });
  }

  // Only count work this role can act on; keep the same zero defaults for the rest.
  const manages = MANAGES(actor.role);
  const db = createAdminClient();
  const unused = { count: 0, error: null };
  const [cooking, ready, discounts, writeOffs, lostCards] = await Promise.all([
    manages || actor.role === "kitchen" ? db
      .from("orders")
      .select("id", { count: "exact", head: true })
      .eq("restaurant_id", actor.restaurantId)
      .eq("written_off", false)
      .in("status", ["received", "preparing"]) : unused,
    manages || SERVES(actor.role) ? readyOrders(db, actor.restaurantId, actor.role === "waiter") : unused,
    manages ? db
      .from("discount_requests")
      .select("id", { count: "exact", head: true })
      .eq("restaurant_id", actor.restaurantId)
      .eq("status", "pending") : unused,
    manages ? db
      .from("write_off_requests")
      .select("id", { count: "exact", head: true })
      .eq("restaurant_id", actor.restaurantId)
      .eq("status", "pending") : unused,
    // Somebody else's: whoever asked for a lost card's change cannot approve it.
    manages ? db
      .from("saldo_card_requests")
      .select("id", { count: "exact", head: true })
      .eq("restaurant_id", actor.restaurantId)
      .eq("status", "pending").neq("requested_by", userId) : unused,
  ]);
  if ([cooking, ready, discounts, writeOffs, lostCards].some(result => result.error)) {
    return await apiError("apiErr.generic", 503);
  }

  return NextResponse.json({
    badges: badgesFor(actor.role, {
      cooking: cooking.count ?? 0,
      ready: ready.count ?? 0,
      approvals: (discounts.count ?? 0) + (writeOffs.count ?? 0) + (lostCards.count ?? 0),
    }),
  });
}
