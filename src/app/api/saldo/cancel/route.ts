import { NextRequest, NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { actingFrontOfHouseMember } from "@/lib/api-guard";
import { jsonBody } from "@/lib/json-body";
import { isUuid } from "@/lib/saldo/load-request";
import { spendRefusal } from "@/lib/saldo/route-refusal";
import { cancelQuote } from "@/lib/saldo/spend";
import { createAdminClient } from "@/lib/supabase/admin";

export const runtime = "nodejs";

// POST /api/saldo/cancel { quoteId }
//
// The customer changed their mind: the held balance is theirs to spend again
// at once, instead of when the quote lapses. A quote already collected is a
// sale and is refused.
export async function POST(req: NextRequest) {
  const actor = await actingFrontOfHouseMember();
  if (!actor) return await apiError("apiErr.forbidden", 403);
  const body = await jsonBody<{ quoteId?: unknown }>(req);
  if (!isUuid(body?.quoteId)) return await spendRefusal("quote");
  const cancelled = await cancelQuote(createAdminClient(), actor.restaurantId, body.quoteId, actor.userId);
  if (!cancelled.ok) return await spendRefusal(cancelled.refusal);
  return NextResponse.json({ ok: true, quoteId: cancelled.data.quote_id, status: cancelled.data.status });
}
