import { NextRequest, NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { actingManagerWithRestaurant } from "@/lib/api-guard";
import { jsonBody } from "@/lib/json-body";
import { normalizeCode } from "@/lib/loyalty/code";
import { codeDigest } from "@/lib/loyalty/credential";
import { isRateLimited } from "@/lib/rate-limit";
import { saldoDebts, saldoTopups } from "@/lib/saldo/refund-read";
import type { SaldoRefundRead } from "@/lib/saldo/refund-view";
import { createAdminClient } from "@/lib/supabase/admin";

export const runtime = "nodejs";

// POST /api/saldo/refund/read { code? }
//
// What a manager or the owner needs to give a top-up back: the Saldo money the
// restaurant still owes, and, with a card's code, that card's top-ups and what
// is left of each. A POST, so the code never rides in a URL.
export async function POST(req: NextRequest) {
  const found = await actingManagerWithRestaurant();
  if (!found) return await apiError("apiErr.forbidden", 403);
  const { actor, userId } = found;
  if (await isRateLimited(`saldo-refund-read:${actor.restaurantId}:${userId}`, 30, 60, "refuse")) {
    return await apiError("apiErr.tooManyWait", 429);
  }
  const body = await jsonBody<{ code?: unknown }>(req);
  const asked = body?.code != null;
  const code = typeof body?.code === "string" ? normalizeCode(body.code) : null;
  const db = createAdminClient();
  try {
    const [debts, account] = await Promise.all([
      saldoDebts(db, actor.restaurantId),
      code ? saldoTopups(db, actor.restaurantId, codeDigest(code)) : null,
    ]);
    const answer: SaldoRefundRead = { ...debts, ...(asked && { account }) };
    return NextResponse.json(answer, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    console.error("saldo refund read failed", error);
    return await apiError("apiErr.generic", 500);
  }
}
