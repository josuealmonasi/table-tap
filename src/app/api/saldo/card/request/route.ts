import { NextRequest, NextResponse } from "next/server";
import { cardCaller, cardReason, PRIVATE } from "@/lib/saldo/card-route";
import { requestCardChange } from "@/lib/saldo/card-requests";
import { isUuid, loadKey } from "@/lib/saldo/load-request";
import { cardRefusal } from "@/lib/saldo/route-refusal";
import { createAdminClient } from "@/lib/supabase/admin";

export const runtime = "nodejs";

// POST /api/saldo/card/request { accountId, action: "unfreeze" | "reissue", fundingId?, reason, key }
//
// Asks for a frozen balance to be usable again: the same card, or a new one
// backed by a top-up's receipt. It changes nothing until a different manager
// or the owner approves it from their own login.
export async function POST(req: NextRequest) {
  const entry = await cardCaller(req, "request");
  if ("refused" in entry) return entry.refused;
  const { restaurantId, userId, body } = entry.caller;
  const { accountId, action, fundingId = null } = body;
  const key = loadKey(body.key);
  const reason = cardReason(body.reason);
  if (!key) return await cardRefusal("client_key");
  if (!isUuid(accountId)) return await cardRefusal("account");
  if (action !== "unfreeze" && action !== "reissue") return await cardRefusal("card_request");
  if (fundingId !== null && !isUuid(fundingId)) return await cardRefusal("evidence");
  if (!reason) return await cardRefusal("reason");
  const asked = await requestCardChange(createAdminClient(), restaurantId, userId, { accountId, action, fundingId, reason }, key);
  if (!asked.ok) return await cardRefusal(asked.refusal);
  return NextResponse.json(asked.data, PRIVATE);
}
