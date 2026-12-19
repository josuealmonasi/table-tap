import type { NextRequest, NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { actingManagerWithRestaurant } from "@/lib/api-guard";
import { jsonBody } from "@/lib/json-body";
import { isRateLimited } from "@/lib/rate-limit";

interface CardCaller {
  restaurantId: string;
  userId: string;
  body: Record<string, unknown>;
}

/** Owner or manager, 30 a minute: the start of every /api/saldo/card route. */
export async function cardCaller(req: NextRequest, what: string): Promise<{ caller: CardCaller } | { refused: NextResponse }> {
  const found = await actingManagerWithRestaurant();
  if (!found) return { refused: await apiError("apiErr.forbidden", 403) };
  const { actor, userId } = found;
  if (await isRateLimited(`saldo-card-${what}:${actor.restaurantId}:${userId}`, 30, 60, "refuse")) {
    return { refused: await apiError("apiErr.tooManyWait", 429) };
  }
  return { caller: { restaurantId: actor.restaurantId, userId, body: await jsonBody<Record<string, unknown>>(req) ?? {} } };
}

/** These answers name a customer's balance or carry a card's code. */
export const PRIVATE = { headers: { "Cache-Control": "private, no-store" } };

/** Why the account is frozen or the card changed, as the audit keeps it. */
export function cardReason(value: unknown): string | null {
  const reason = typeof value === "string" ? value.trim() : "";
  return reason.length >= 3 && reason.length <= 500 ? reason : null;
}
