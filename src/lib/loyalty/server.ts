// ============================================================================
// Stamping and redeeming, for the routes that let staff do it.
//
// SERVER-ONLY: reads with the secret key. Whether the scanner is shown and
// whether a stamp is taken are the same question, answered here once — a
// screen that offered "Sellar tarjeta" to a restaurant whose program is off
// would be offering a button the route then refuses, the app's oldest bug.
// ============================================================================
import { cardIdForCode, cardLabel } from "./credential";
import { createAdminClient } from "@/lib/supabase/admin";
import { can, type PlanLimits } from "@/lib/plan";
import { standing, type Standing } from "@/lib/loyalty/standing";
import { ladderOf, type LadderStep } from "@/lib/loyalty/ladder";
import { walletCardChanged } from "@/lib/loyalty/wallet/updates";

export interface LoyaltyProgram {
  active: boolean;
  /** The round's length: the last step's visits. */
  goal: number;
  /** The last step's reward. */
  reward: string;
  /** Never empty: a program saved before the ladder is its one step. */
  steps: LadderStep[];
}

/** The restaurant's program, or null when it has never set one up. */
export async function programOf(restaurantId: string, requireRead = false): Promise<LoyaltyProgram | null> {
  const { data, error } = await createAdminClient()
    .from("loyalty_programs")
    .select("active, goal, reward, steps")
    .eq("restaurant_id", restaurantId)
    .maybeSingle();
  // Optional menu decoration can disappear; an editor must never save over a failed read.
  if (error && requireRead) throw new Error(`Could not read the loyalty program: ${error.message}`);
  if (error || !data) return null;
  return { active: data.active, goal: data.goal, reward: data.reward, steps: ladderOf(data.steps, data.goal, data.reward) };
}

/** What a card's standing is worked out from. */
export const CARD_COLUMNS = "id, goal, steps, round_no";

export interface CardRow {
  id: string;
  goal: number;
  steps: unknown;
  round_no: number;
}

export interface CardState {
  progress: number;
  ladder: LadderStep[];
  /** The steps redeemed in the card's current round. */
  done: number[];
}

/**
 * A card's progress, its ladder and what it has redeemed this round — the
 * three things every screen that shows a card needs. `programReward` is only
 * for a card from before the ladder, whose one step is its goal and the
 * program's reward. Null when a read fails: a card is never shown on a guess.
 */
export async function cardState(card: CardRow, programReward: string): Promise<CardState | null> {
  const db = createAdminClient();
  const [progress, done] = await Promise.all([
    db.rpc("loyalty_progress", { p_card: card.id }),
    db.from("loyalty_redemptions").select("step").eq("card_id", card.id).eq("round_no", card.round_no),
  ]);
  if (progress.error || done.error) {
    console.error("loyalty card read failed");
    return null;
  }
  return {
    progress: Number(progress.data ?? 0),
    ladder: ladderOf(card.steps, card.goal, programReward),
    done: (done.data ?? []).flatMap(r => (typeof r.step === "number" ? [r.step] : [])),
  };
}

/**
 * Where a card stands after a stamp the database has already made. If the card cannot be read back, the count the database answered with
 * is still true — only the name of the next reward is missing — and saying it
 * failed would invite another tap. Redemptions save their whole answer under
 * the lock instead: a waiter told one failed used to spend the NEXT reward.
 */
export async function standingAfter(
  restaurantId: string,
  cardId: string,
  answered: { progress: number; goal: number },
): Promise<CardResult> {
  return (await standingNow(restaurantId, cardId)) ?? {
    standing: standing(answered.progress, [{ visits: answered.goal, reward: "" }]),
    round: null,
    label: cardLabel(cardId),
  };
}

/** One of this restaurant's cards, where it stands now. */
async function standingNow(restaurantId: string, cardId: string): Promise<CardResult | null> {
  const { data: card, error } = await createAdminClient()
    .from("loyalty_cards")
    .select(CARD_COLUMNS)
    .eq("restaurant_id", restaurantId)
    .eq("id", cardId)
    .maybeSingle();
  if (error || !card) return null;
  const program = await programOf(restaurantId);
  const state = await cardState(card, program?.reward ?? "");
  return state ? { standing: standing(state.progress, state.ladder, state.done), round: card.round_no, label: cardLabel(card.id) } : null;
}

/** The program available under the restaurant's plan and settings. */
export async function activeProgramOf(restaurantId: string, limits: PlanLimits | null): Promise<LoyaltyProgram | null> {
  if (!limits || !can(limits, "loyalty")) return null;
  const program = await programOf(restaurantId);
  return program?.active === true ? program : null;
}

/** Whether staff may stamp cards here right now. */
export async function loyaltyOn(restaurantId: string, limits: PlanLimits | null): Promise<boolean> {
  return (await activeProgramOf(restaurantId, limits)) !== null;
}

export interface CardResult {
  /** Its rewards included: the next one is `standing.next`. */
  standing: Standing;
  /** Null only when the post-stamp read failed; never guess a redeemable round. */
  round: number | null;
  label?: string;
}

/** Why the sale named for a stamp did not qualify (`loyalty_stamp_v2`). */
export type StampRefusal = "saleNotPaid" | "saleNotToday" | "saleUsed";

export type StampResult =
  | (CardResult & { stamped: boolean })
  | { error: "notHere" | "failed" }
  | { refused: StampRefusal };

/**
 * Today's visit on a card, for this restaurant only.
 *
 * `stamped: false` is not a failure: the card already has today's visit, and
 * saying so is the answer. The database function refuses a card of another
 * restaurant's by returning nothing, which is the one case worth an error.
 * `saleId` is the paid sale the visit stands on; null only for a manager's
 * override, which the route alone may decide (review 2026-11-25).
 */
export async function stamp(restaurantId: string, code: string, actor: string, saleId: string | null): Promise<StampResult> {
  const cardId = await cardIdForCode(code, restaurantId).catch(() => undefined);
  if (!cardId) return { error: cardId === null ? "notHere" : "failed" };
  const db = createAdminClient();
  const { data, error } = await db.rpc("loyalty_stamp_by_card", {
    p_restaurant: restaurantId,
    p_card: cardId,
    p_actor: actor,
    p_order: saleId,
  });
  if (error) {
    console.error("loyalty stamp failed");
    return { error: "failed" };
  }
  const row = (data as { progress: number; goal: number; stamped: boolean; refusal: StampRefusal | null }[] | null)?.[0];
  if (!row) return { error: "notHere" };
  if (row.refusal) return { refused: row.refusal };
  if (row.stamped) walletCardChanged(restaurantId, cardId);
  return { ...await standingAfter(restaurantId, cardId, row), stamped: row.stamped };
}
