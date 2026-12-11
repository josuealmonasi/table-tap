import { NextRequest, NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { actingCardKeeper, actingManager } from "@/lib/api-guard";
import { frozenBlocks } from "@/lib/plan-guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { cardIdForCode, cardLabel, codeDigest } from "@/lib/loyalty/credential";
import { readCardCode, staleCardTab } from "@/lib/loyalty/request-code";
import { standing } from "@/lib/loyalty/standing";
import { allowedStampAdjustments } from "@/lib/loyalty/adjust-limits";
import { localToday } from "@/lib/loyalty/day";
import { CARD_COLUMNS, cardState, programOf, type CardRow } from "@/lib/loyalty/server";
import { saldoBlocksCardDelete } from "@/lib/saldo/delete-refusal";

export const runtime = "nodejs";

// POST /api/loyalty/lookup { code } — one of this restaurant's cards, with every
// visit and who stamped it. Owner, manager or Support: this is where a stamp
// with no sale behind it shows up, so it names the staff the diner's page
// never does, and where Support adds or takes back stamps (backlog 115).
export const GET = staleCardTab;

export async function POST(req: NextRequest) {
  if (req.nextUrl.searchParams.has("code") || req.nextUrl.searchParams.has("c")) return staleCardTab();
  const actor = await actingCardKeeper();
  if (!actor) return await apiError("apiErr.forbidden", 403);

  const code = await readCardCode(req);
  if (!code) return await apiError("rewards.invalid", 400);

  const db = createAdminClient();
  const { data: card } = await db
    .from("loyalty_cards")
    .select(`${CARD_COLUMNS}, created_at`)
    .eq("restaurant_id", actor.restaurantId)
    .eq("credential_digest", codeDigest(code))
    .maybeSingle<CardRow & { created_at: string }>();
  if (!card) return await apiError("apiErr.loyaltyNotHere", 404);

  const program = await programOf(actor.restaurantId);
  const [state, visits, spent, restaurant, adjusted] = await Promise.all([
    cardState(card, program?.reward ?? ""),
    db.from("loyalty_visits").select("id, visit_day, actor_email, created_at").eq("card_id", card.id)
      .order("visit_day", { ascending: false }).limit(100),
    db.from("loyalty_redemptions").select("reward, actor_email, created_at").eq("card_id", card.id)
      .order("created_at", { ascending: false }).limit(50),
    db.from("restaurants").select("timezone").eq("id", actor.restaurantId).single(),
    db.from("loyalty_adjustments").select("id, delta, reason, actor_email, created_at").eq("card_id", card.id)
      .order("created_at", { ascending: false }).limit(50),
  ]);
  if (!state) return await apiError("apiErr.generic", 500);
  const today = localToday(restaurant.data?.timezone ?? null);
  // The last reward spent: a visit before it is part of the record that reward
  // was earned on, and `loyalty_unstamp()` refuses to take it back.
  const lastSpent = Math.max(-Infinity, ...(spent.data ?? []).map(r => Date.parse(r.created_at)));

  return NextResponse.json({
    suffix: cardLabel(card.id),
    round: card.round_no,
    standing: standing(state.progress, state.ladder, state.done),
    allowedAdjustments: allowedStampAdjustments(state.progress, card.goal),
    since: card.created_at.slice(0, 10),
    // Only today's may be undone, and not once a reward was spent after it:
    // either way the visit is part of the record. The same rule as
    // `loyalty_unstamp()`, so the screen never offers an undo it refuses.
    visits: (visits.data ?? []).map(v => ({
      id: v.id,
      day: v.visit_day,
      by: v.actor_email,
      // And not when a stamp taken back by hand left nothing to undo.
      undoable: v.visit_day === today && lastSpent < Date.parse(v.created_at) && state.progress >= 1,
    })),
    redeemed: (spent.data ?? []).map(r => ({ day: r.created_at.slice(0, 10), reward: r.reward, by: r.actor_email })),
    // Stamps added or taken back by hand, signed, with why (backlog 115).
    adjusted: (adjusted.data ?? []).map(a => ({ id: a.id, day: a.created_at.slice(0, 10), delta: a.delta, reason: a.reason, by: a.actor_email })),
  });
}

export async function DELETE(req: NextRequest) {
  if (req.nextUrl.searchParams.has("code") || req.nextUrl.searchParams.has("c")) return staleCardTab();
  const actor = await actingManager();
  if (!actor) return await apiError("apiErr.forbidden", 403);
  const frozen = await frozenBlocks(actor.restaurantId);
  if (frozen) return frozen;

  const code = await readCardCode(req);
  if (!code) return await apiError("rewards.invalid", 400);

  const cardId = await cardIdForCode(code, actor.restaurantId).catch(() => undefined);
  if (cardId === undefined) return await apiError("apiErr.generic", 503);
  if (!cardId) return await apiError("apiErr.loyaltyNotHere", 404);
  const { data: deleted, error } = await createAdminClient().rpc("loyalty_delete_card_by_card", {
    p_restaurant: actor.restaurantId, p_card: cardId, p_actor: actor.email,
  });
  if (error) {
    const saldo = await saldoBlocksCardDelete(error, "staff");
    if (saldo) return saldo;
    console.error("loyalty: manager card delete failed");
    return await apiError("apiErr.generic", 500);
  }
  if (!deleted) return await apiError("apiErr.loyaltyNotHere", 404);
  return NextResponse.json({ ok: true });
}
