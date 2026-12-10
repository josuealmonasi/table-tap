// SERVER-ONLY. Stamps added or taken back by hand (backlog 115).
import { cardIdForCode } from "./credential";
import { walletCardChanged } from "./wallet/updates";
import { createAdminClient } from "@/lib/supabase/admin";
import { standingAfter, type CardResult } from "@/lib/loyalty/server";
import { REASON_MAX, REASON_MIN } from "@/lib/loyalty/adjust-limits";


export type AdjustRefusal = "belowZero" | "aboveGoal";

export type AdjustResult =
  | CardResult
  | { error: "notHere" | "failed" }
  | { refused: AdjustRefusal };

/** The reason as it will be saved, or null when it is too short or too long. */
export function adjustReason(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const reason = value.trim().replace(/\s+/g, " ");
  return reason.length >= REASON_MIN && reason.length <= REASON_MAX ? reason : null;
}

/**
 * The database decides the bounds with the card locked — never below zero,
 * never past the card's goal — so two hands on one card cannot both pass.
 */
export async function adjustStamps(restaurantId: string, code: string, actor: string, delta: number, reason: string): Promise<AdjustResult> {
  const cardId = await cardIdForCode(code, restaurantId).catch(() => undefined);
  if (!cardId) return { error: cardId === null ? "notHere" : "failed" };
  const { data, error } = await createAdminClient().rpc("loyalty_adjust_by_card", {
    p_restaurant: restaurantId, p_card: cardId, p_actor: actor, p_delta: delta, p_reason: reason,
  });
  if (error) {
    console.error("loyalty adjust failed");
    return { error: "failed" };
  }
  const row = (data as { progress: number; goal: number; refusal: AdjustRefusal | null }[] | null)?.[0];
  if (!row) return { error: "notHere" };
  if (row.refusal) return { refused: row.refusal };
  walletCardChanged(restaurantId, cardId);
  return standingAfter(restaurantId, cardId, row);
}
