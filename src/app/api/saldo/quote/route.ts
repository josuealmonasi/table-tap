import { NextRequest, NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { actingFrontOfHouseMember } from "@/lib/api-guard";
import { jsonBody } from "@/lib/json-body";
import { TAKES_COUNTER_ORDERS } from "@/lib/membership";
import { guardOrder } from "@/lib/order-guard";
import { isRateLimited } from "@/lib/rate-limit";
import { reviewedOrderIds } from "@/lib/reviewed-order-ids";
import { isUuid, loadKey } from "@/lib/saldo/load-request";
import { spendRefusal } from "@/lib/saldo/route-refusal";
import { quoteAnswer, quoteBill, quoteTill, spendCard, spendCeiling } from "@/lib/saldo/spend";
import { createAdminClient } from "@/lib/supabase/admin";
import { MAX_BILL_ORDERS } from "@/lib/table-bill";
import { priceTillCart, TILL_RESTAURANT } from "@/lib/till-pricing";
import type { OrderLineItem } from "@/lib/types";

export const runtime = "nodejs";

interface QuoteBody {
  code?: unknown; key?: unknown; maxCents?: unknown; offline?: unknown;
  /** A counter sale not rung yet. */
  posRef?: unknown; items?: unknown; tipPct?: unknown; tipAmount?: unknown;
  /** Orders already served: a table's, or one counter order (tableId null). */
  tableId?: unknown; orderIds?: unknown; tipCents?: unknown;
}

// POST /api/saldo/quote { code, key, maxCents?, posRef, items, tipPct?, tipAmount? }
//                    or { code, key, maxCents?, tableId, orderIds, tipCents? }
//
// Staff scan the customer's card and learn how much of a sale its balance pays
// and how much is left for cash or the terminal. That part of the balance is
// held for fifteen minutes. Nothing is paid here: a counter sale is then rung
// by /api/pos/order with `saldoQuote`, a bill by /api/saldo/collect. The card's
// code travels in this body only, so the sale itself, which the till may save
// on the device, never carries it.
export async function POST(req: NextRequest) {
  const actor = await actingFrontOfHouseMember();
  if (!actor) return await apiError("apiErr.forbidden", 403);
  const body = await jsonBody<QuoteBody>(req);
  if (!body) return await apiError("apiErr.invalidRequest", 400);
  const till = body.posRef !== undefined;
  // Who may sell at the counter, before the card's code is looked at.
  if (till && !TAKES_COUNTER_ORDERS(actor.role)) return await apiError("apiErr.forbidden", 403);
  if (body.offline !== undefined) return await spendRefusal("offline");
  // Fail closed: this route takes a card credential.
  if (await isRateLimited(`saldo-quote:${actor.restaurantId}:${actor.userId}`, 30, 60, "refuse")) {
    return await apiError("apiErr.tooManyWait", 429);
  }
  const key = loadKey(body.key);
  const ceiling = spendCeiling(body.maxCents);
  if (ceiling === undefined) return await spendRefusal("amount");
  if (!key) return await spendRefusal("client_key");

  const db = createAdminClient();
  const staff = { userId: actor.userId, email: actor.email };
  let quoted;
  if (till) {
    if (!isUuid(body.posRef) || !Array.isArray(body.items) || !body.items.length) return await apiError("apiErr.invalidRequest", 400);
    // The same checks and the same price as the sale this becomes.
    const guard = guardOrder({ channel: "till", restaurantId: actor.restaurantId });
    const blocked = await guard.access();
    if (blocked) return blocked;
    const payable = await guard.method({ pay: "cash" });
    if (payable.refused) return payable.refused;
    const { data: restaurant } = await db.from("restaurants").select(TILL_RESTAURANT).eq("id", actor.restaurantId).single();
    if (!restaurant) return await apiError("apiErr.forbidden", 403);
    const closed = await guard.state(db, restaurant);
    if (closed) return closed;
    const lines = await guard.lines(body.items as OrderLineItem[]);
    if (lines.refused) return lines.refused;
    const pricing = priceTillCart(lines.lines, lines.promotions, restaurant, body);
    const card = await spendCard(db, actor.restaurantId, body.code);
    if (!card.ok) return await spendRefusal(card.refusal);
    quoted = await quoteTill(db, actor.restaurantId, card, staff, { posRef: body.posRef,
      totalCents: Math.round(pricing.total * 100), tipCents: Math.round(pricing.tip * 100), ceilingCents: ceiling }, key);
  } else {
    const tableId = body.tableId === null || body.tableId === undefined ? null : body.tableId;
    const orderIds = reviewedOrderIds(body.orderIds);
    const tipCents = body.tipCents === undefined ? 0 : body.tipCents;
    if ((tableId !== null && !isUuid(tableId)) || !orderIds?.length || orderIds.length > MAX_BILL_ORDERS
      || typeof tipCents !== "number" || !Number.isSafeInteger(tipCents) || tipCents < 0) {
      return await apiError("apiErr.invalidRequest", 400);
    }
    const card = await spendCard(db, actor.restaurantId, body.code);
    if (!card.ok) return await spendRefusal(card.refusal);
    quoted = await quoteBill(db, actor.restaurantId, card, staff, { tableId, orderIds, tipCents, ceilingCents: ceiling }, key);
  }
  if (!quoted.ok) return await spendRefusal(quoted.refusal);
  return NextResponse.json(quoteAnswer(quoted.data), { headers: { "Cache-Control": "private, no-store" } });
}
