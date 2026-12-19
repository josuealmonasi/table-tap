import { after, NextRequest, NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { jsonBody } from "@/lib/json-body";
import { fetchTableBill } from "@/lib/bill-data";
import { PaymentAttributionRequired } from "@/lib/payment-coverage";
import { ownBillAccess } from "@/lib/legacy-bill-access";
import { isRoomLimited, isTableLimited } from "@/lib/rate-limit";
import { reviewedOrderIds } from "@/lib/reviewed-order-ids";
import { clearSettledBill } from "@/lib/saldo/after-spend";
import { isUuid, loadKey } from "@/lib/saldo/load-request";
import { spendRefusal } from "@/lib/saldo/route-refusal";
import { alreadyPaid, payBill, settlementAnswer, spendCard, spendCeiling } from "@/lib/saldo/spend";
import { splitInProgress } from "@/lib/split-service";
import { createAdminClient } from "@/lib/supabase/admin";
import { MAX_BILL_ORDERS } from "@/lib/table-bill";
import { staffOpenedBill } from "@/lib/table-session";
import { drainTicketEmails } from "@/lib/ticket-email";

export const runtime = "nodejs";

const NO_STORE = { headers: { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" } };

// POST /api/saldo/pay { restaurantId, tableId, sessionId?, orderIds, code, maxCents, key }
//
// A diner pays orders of their own table from their own phone with their
// card's balance. The same people may pay the same orders as with a card
// (/api/bill/pay): somebody at the table, a bill no waiter opened and nobody
// is dividing. Whole orders only, and `maxCents` is what the screen showed:
// the amount is the database's, refused if it is now more. The code is the
// credential, read from the body, digested at once and never logged.
export async function POST(req: NextRequest) {
  // Fail closed: a route that takes a card credential must not be guessable when the limiter is down.
  if (await isRoomLimited(req, "saldo-pay", 10, 60, "refuse")) return await apiError("apiErr.tooManyAttempts", 429);
  const body = await jsonBody<{ restaurantId?: unknown; tableId?: unknown; sessionId?: unknown; orderIds?: unknown;
    code?: unknown; maxCents?: unknown; key?: unknown }>(req);
  if (!body || !isUuid(body.restaurantId) || !isUuid(body.tableId)) return await apiError("apiErr.invalidRequest", 400);
  const { restaurantId, tableId } = body;
  if (await isTableLimited(req, "saldo-pay", tableId, 10, 60, "refuse")) return await apiError("apiErr.tooManyAttempts", 429);
  const orderIds = reviewedOrderIds(body.orderIds);
  const ceiling = spendCeiling(body.maxCents);
  const key = loadKey(body.key);
  if (!orderIds?.length || orderIds.length > MAX_BILL_ORDERS) return await apiError("apiErr.invalidRequest", 400);
  if (!ceiling) return await spendRefusal("amount");
  if (!key) return await spendRefusal("client_key");

  const db = createAdminClient();
  const card = await spendCard(db, restaurantId, body.code);
  if (!card.ok) return await spendRefusal(card.refusal);
  const bill = { tableId, orderIds, ceilingCents: ceiling };
  // A retry after a lost answer: the sitting may have closed with the payment,
  // and "the bill changed" would deny a payment that was made. The database
  // answers the saved result only to the same card and the same details.
  if (await alreadyPaid(db, restaurantId, key)) {
    const again = await payBill(db, restaurantId, card, bill, key);
    return again.ok ? NextResponse.json(settlementAnswer(again.data), NO_STORE) : await spendRefusal(again.refusal);
  }

  const member = await ownBillAccess(req, restaurantId, tableId, typeof body.sessionId === "string" ? body.sessionId : undefined, orderIds).catch(() => null);
  if (!member) return await apiError("apiErr.tableJoin", 403);
  // Neither guard may answer "no" because it could not read (see /api/bill/pay).
  const waiterSettles = await staffOpenedBill(restaurantId, tableId, member.sessionId).catch(() => null);
  if (waiterSettles === null) return await apiError("apiErr.verifyOrders", 503);
  if (waiterSettles) return await apiError("apiErr.waiterSettles", 409);
  const dividing = await splitInProgress(restaurantId, tableId, member.sessionId).catch(() => null);
  if (dividing === null) return await apiError("apiErr.verifyOrders", 503);
  if (dividing) return await spendRefusal("split");

  // The orders this phone may pay, by the sitting its cookie proved.
  const visible = await fetchTableBill(restaurantId, tableId, "diner", member.sessionId, member)
    .catch(error => error instanceof PaymentAttributionRequired ? "review" as const : null);
  if (visible === "review") return await spendRefusal("review");
  if (!visible) return await apiError("apiErr.verifyOrders", 503);
  const payable = new Set(visible.filter(o => !o.paid).map(o => o.id));
  if (!orderIds.every(id => payable.has(id))) return await spendRefusal("order");
  const paid = await payBill(db, restaurantId, card, bill, key);
  if (!paid.ok) return await spendRefusal(paid.refusal);
  after(() => drainTicketEmails());
  await clearSettledBill(restaurantId, paid.data.order_ids);
  return NextResponse.json(settlementAnswer(paid.data), NO_STORE);
}
