import { after, NextRequest, NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { actingFrontOfHouseMember } from "@/lib/api-guard";
import { collectingShiftId } from "@/lib/collecting-shift";
import { jsonBody } from "@/lib/json-body";
import { terminalRef } from "@/lib/pos-sale";
import { isRateLimited } from "@/lib/rate-limit";
import { clearSettledBill, logSpend } from "@/lib/saldo/after-spend";
import { isUuid } from "@/lib/saldo/load-request";
import { spendRefusal } from "@/lib/saldo/route-refusal";
import { settlementAnswer, settleQuote } from "@/lib/saldo/spend";
import { createAdminClient } from "@/lib/supabase/admin";
import { drainTicketEmails } from "@/lib/ticket-email";

export const runtime = "nodejs";

// POST /api/saldo/collect { quoteId, method?: "cash" | "card", terminalRef?, skipTicketEmail? }
//
// Collect a quoted bill: the balance and the rest, cash or the restaurant's
// own terminal, in one transaction. `method` is left out when the balance pays
// all of it. Any change to the orders since the quote refuses it and records
// nothing, so a terminal charge already made is recorded as a partial
// collection of a bill that is still owed whole. A repeat answers the first
// result.
export async function POST(req: NextRequest) {
  const actor = await actingFrontOfHouseMember();
  if (!actor) return await apiError("apiErr.forbidden", 403);
  const body = await jsonBody<{ quoteId?: unknown; method?: unknown; terminalRef?: unknown; skipTicketEmail?: unknown; offline?: unknown }>(req);
  if (body?.offline !== undefined) return await spendRefusal("offline");
  if (await isRateLimited(`saldo-collect:${actor.restaurantId}:${actor.userId}`, 60, 60, "refuse")) {
    return await apiError("apiErr.tooManyWait", 429);
  }
  if (!body || !isUuid(body.quoteId)) return await spendRefusal("quote");
  if (body.method === "online") return await spendRefusal("online_mixed");
  if (body.method !== undefined && body.method !== null && body.method !== "cash" && body.method !== "card") return await spendRefusal("rest_tender");
  const method = body.method ?? null;
  const db = createAdminClient();
  const paid = await settleQuote(db, actor.restaurantId, body.quoteId, actor, { method,
    terminalRef: method === "card" ? terminalRef(body.terminalRef) : null,
    cashShiftId: method === "cash" ? await collectingShiftId(db, actor.restaurantId) : null,
    skipTicketEmail: body.skipTicketEmail === true });
  if (!paid.ok) return await spendRefusal(paid.refusal);
  after(() => drainTicketEmails());
  const { tableLabel } = await clearSettledBill(actor.restaurantId, paid.data.order_ids);
  if (!paid.data.replayed) await logSpend(actor, paid.data, { table: tableLabel });
  return NextResponse.json(settlementAnswer(paid.data), { headers: { "Cache-Control": "private, no-store" } });
}
