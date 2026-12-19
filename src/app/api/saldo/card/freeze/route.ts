import { NextRequest, NextResponse } from "next/server";
import { cardCaller, cardReason, PRIVATE } from "@/lib/saldo/card-route";
import { freezeAccount } from "@/lib/saldo/controls";
import { isUuid, loadKey } from "@/lib/saldo/load-request";
import { cardRefusal } from "@/lib/saldo/route-refusal";
import { createAdminClient } from "@/lib/supabase/admin";

export const runtime = "nodejs";

// POST /api/saldo/card/freeze { accountId, reason, key }
//
// One manager or the owner stops a lost card at once. Nothing can be spent or
// topped up until two people agree on what comes next.
export async function POST(req: NextRequest) {
  const entry = await cardCaller(req, "freeze");
  if ("refused" in entry) return entry.refused;
  const { restaurantId, userId, body } = entry.caller;
  const key = loadKey(body.key);
  const reason = cardReason(body.reason);
  if (!key) return await cardRefusal("client_key");
  if (!isUuid(body.accountId)) return await cardRefusal("account");
  if (!reason) return await cardRefusal("reason");
  const done = await freezeAccount(createAdminClient(), restaurantId, body.accountId, userId, reason, key);
  if (!done.ok) return await cardRefusal(done.refusal);
  return NextResponse.json({ status: done.data.status, replayed: done.data.replayed }, PRIVATE);
}
