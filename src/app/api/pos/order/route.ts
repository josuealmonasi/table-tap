import { RESTAURANT_CLOSING_CODE, RESTAURANT_SUSPENDED_CODE, queuedBeforeSuspension } from "@/lib/restaurant-suspension";
import { after } from "next/server";
import { drainTicketEmails } from "@/lib/ticket-email";
import { saleCard } from "@/lib/loyalty/sale-card";
import { orderItemsWithRevenue } from "@/lib/order-line-revenue";
import { invalidatePublicMenu } from "@/lib/public-menu-cache";
import { orderRequestScope } from "@/lib/order-request";
import { readOfflineContext, contextCoveredSale } from "@/lib/offline-authority";
import { NextRequest, NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { jsonBody } from "@/lib/json-body";
import { actingFrontOfHouseMember, actingStaff } from "@/lib/api-guard";
import { recordOrderTaker } from "@/lib/order-taker";
import { TAKES_COUNTER_ORDERS } from "@/lib/membership";
import { guardOrder } from "@/lib/order-guard";
import { getPlan } from "@/lib/plan-server";
import { can } from "@/lib/plan";
import { createAdminClient } from "@/lib/supabase/admin";
import { capName, capNote } from "@/lib/notes";
import { priceTillCart, TILL_RESTAURANT } from "@/lib/till-pricing";
import { logSpend } from "@/lib/saldo/after-spend";
import { isUuid } from "@/lib/saldo/load-request";
import { saldoRefusal } from "@/lib/saldo/refusal";
import { spendRefusal } from "@/lib/saldo/route-refusal";
import { settlementAnswer, type SaldoSettlement } from "@/lib/saldo/spend";
import { raiseStockNotifications } from "@/lib/stock-service";
import { logEvent } from "@/lib/activity-log";
import { logDetail } from "@/lib/log-detail";
import { orderCode } from "@/lib/types";
import { chargeRefusal, type ChargeResult } from "@/lib/account-charge";
import { offlineCharge } from "@/lib/offline-sale";
import { stockDemand, toDemandPayload, parseReserveResult } from "@/lib/stock";
import { saleReceipt } from "@/lib/pos-receipt";
import { existingTicket, otherRestaurant, terminalRef, type PosSaleBody } from "@/lib/pos-sale";
import { receiveOffline } from "@/lib/offline-intake";
import { collectingShiftId } from "@/lib/collecting-shift";
import { ORDER_CATALOG_CHANGED_CODE } from "@/lib/order-catalog";

export const runtime = "nodejs";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * POST /api/pos/order — a cashier rings a sale at the counter.
 *
 * The money is already in the drawer by the time this is called: the customer
 * paid cash, or a card on the restaurant's own terminal. Nothing here talks to
 * Stripe, which is why the order arrives paid and on the pass in one step
 * rather than waiting for anyone to confirm it.
 *
 * The order of work is what keeps it safe:
 *
 *   1. Price it from the DATABASE. The till sends what was ordered, never what
 *      it costs — same `verifyCart` and `priceCart` the diner's own cart runs,
 *      so a dish cannot be one price at the counter and another on a phone.
 *   2. Ring it in ONE transaction (`ring_pos_sale`, `ring_pos_account`): the
 *      stock, the order, the payment and the voucher commit together or not at
 *      all. If a portion went while the cashier was ringing it up, it refuses
 *      and names what is short before any payment is recorded — the
 *      alternative is selling food the kitchen cannot make.
 *   3. Then the log and the receipt, which a sale that happened survives.
 *
 * `pos_ref` makes the whole thing idempotent. A request that times out and is
 * sent again finds the ticket the first one rang, under the same lock, rather
 * than charging twice and putting a second ticket on the pass.
 */
export async function POST(req: NextRequest) {
  const actor = await actingStaff();
  if (!actor) return await apiError("apiErr.forbidden", 403);
  if (!TAKES_COUNTER_ORDERS(actor.role)) return await apiError("apiErr.forbidden", 403);

  const body = await jsonBody<PosSaleBody & { offline?: unknown }>(req);
  if (!body) return await apiError("apiErr.invalidRequest", 400);
  const elsewhere = await otherRestaurant(body, actor.restaurantId);
  if (elsewhere) return elsewhere;
  // Tickets this request's payment queued for the card's email go out once it
  // has answered; registered only once the caller and the request are valid.
  after(() => drainTicketEmails());
  // Rung while the connection was gone and sent now: it already happened.
  // Receiving its money may queue a manager review after a freeze or downgrade;
  // the checks below still refuse new sales on that same plan.
  if (body.offline !== undefined) return await receiveOffline(actor, body);
  // Every precondition of a new sale, in the till's order (ORDER_CHANNELS):
  // a frozen subscription and the till tier, before the body is read.
  const guard = guardOrder({ channel: "till", restaurantId: actor.restaurantId });
  const blocked = await guard.access();
  if (blocked) return blocked;
  const { posRef, items, method } = body;

  // The till's own random UUID, never a guessable string: the reference is
  // what a retry is matched on, and it becomes the order's id.
  if (typeof posRef !== "string" || !UUID.test(posRef) || !Array.isArray(items) || items.length === 0) {
    return await apiError("apiErr.invalidRequest", 400);
  }
  if (method !== "cash" && method !== "card" && method !== "account" && method !== "saldo") {
    return await apiError("apiErr.invalidRequest", 400);
  }
  // Paid with the customer's balance, all of it or with the rest in cash or on
  // the terminal: the quote holds that part (/api/saldo/quote).
  const saldoQuote = body.saldoQuote;
  let spender: string | null = null;
  if (saldoQuote !== undefined || method === "saldo") {
    if (method === "account") return await spendRefusal("on_account");
    if (body.collected !== undefined) return await spendRefusal("offline");
    if (!isUuid(saldoQuote)) return await spendRefusal("quote");
    // The database checks this login's role again as the balance is spent.
    spender = (await actingFrontOfHouseMember())?.userId ?? null;
    if (!spender) return await apiError("apiErr.forbidden", 403);
  }
  // "Ponlo en mi cuenta": the food goes out now and the account owes it. The
  // cashier ringing it is the approval; the account's ceiling is checked
  // under its lock, in the same transaction that creates the sale.
  const onAccount = method === "account";
  if (onAccount && typeof body.accountId !== "string") return await apiError("apiErr.invalidRequest", 400);
  // An open account needs its tier; cash and card need nothing more here.
  const payable = await guard.method({ pay: method === "saldo" ? "cash" : method });
  if (payable.refused) return payable.refused;

  const db = createAdminClient();
  // The drawer this cash goes into, captured as the sale starts.
  const cashShift = method === "cash" ? await collectingShiftId(db, actor.restaurantId) : null;

  // The same sale, sent twice. Answer with the ticket that already exists
  // rather than ringing it again — and only this restaurant's ticket.
  const already = await existingTicket(db, posRef, actor.restaurantId, body);
  if (already) return already;

  // Read with the secret key, not the staff session. `restaurants` grants a
  // browser only the columns a diner's menu needs, so a cashier's own client
  // cannot see `service_pct` — and a till that cannot read the service charge
  // cannot price a sale. Every query below is scoped to the actor's own
  // restaurant, which is what makes that safe.
  const { data: restaurant } = await db
    .from("restaurants")
    .select(TILL_RESTAURANT)
    .eq("id", actor.restaurantId)
    .single();
  if (!restaurant) return await apiError("apiErr.forbidden", 403);
  // Closing; suspended (no new sale, but money already collected is kept:
  // posSuspensionAnswer); and only a menu serving now, as on a diner's phone.
  const closed = await guard.state(db, restaurant, {
    held: body.collected !== undefined,
    collectedAt: body.collected === undefined ? null : offlineCharge(body.collected)?.at ?? null,
    queuedBefore: () => queuedBeforeSuspension(db, actor.restaurantId, posRef, restaurant.suspended_at),
  });
  if (closed) return closed;

  // Priced from the database by the same guard checkout uses, so a dish
  // cannot be one price at the counter and another on a phone.
  const result = await guard.lines(items);
  if (result.refused) return result.refused;
  const { promotions } = result;
  const verified = result.lines;

  // On an account there is no tip yet: it is left when the account is paid.
  const pricing = priceTillCart(verified, promotions, restaurant, onAccount ? {} : body);

  // Only at the counter. The flag means "needs no preparation", and the
  // counter is the one place where that also means already delivered — a
  // bottled water ordered from table 6 still has to be carried to table 6.
  //
  // And on Caja, always: it is the register on its own, with no kitchen board
  // for a sale to wait on, so every sale is served where it is paid.
  //
  // A sale of nothing but shelf items was handed over across the counter as
  // it was rung up, so it is finished, not waiting: no kitchen ticket, nothing
  // on the pass, no name to call out. One prepared line makes it an ordinary
  // order again.
  const plan = await getPlan(actor.restaurantId);
  const noBoard = plan ? !can(plan.limits, "kitchenBoard") : false;
  const handedOverAtOnce =
    verified.length > 0 && (noBoard || verified.every(line => line.skipsKitchen));

  const finalStatus = handedOverAtOnce ? "completed" : "received";

  // A changed menu must not settle more than the drawer received.
  const collected = body.collected === undefined ? null : offlineCharge(body.collected);
  if (body.collected !== undefined && (!collected || Math.abs(collected.total - pricing.total) > 0.005)) {
    // The drawer holds what the till charged, not today's price: refused here,
    // and kept on the device to be recorded as collected (`held`).
    return await apiError("apiErr.posMismatch", 409, undefined, { held: true });
  }
  if (collected) {
    const context = readOfflineContext(body.collectorContext, actor.restaurantId);
    if (!context || context.collector !== actor.email || context.currency !== restaurant.currency || !contextCoveredSale(context, collected.at)) {
      return await apiError("apiErr.offlineCollector", 409, undefined, { held: true });
    }
  }
  const loyalty = await saleCard(actor.restaurantId, body.loyaltyCode, false, body.loyaltyAttachment);
  if (loyalty.error) return loyalty.error;
  const common = {
    p_restaurant: actor.restaurantId, p_ref: posRef, p_actor: actor.email, p_status: finalStatus,
    p_threshold: Number(restaurant.low_stock_threshold) || 0,
    p_inventory: Boolean(plan && can(plan.limits, "inventory")),
    p_revision: result.catalogRevision,
    p_demand: toDemandPayload(stockDemand(verified)),
    p_order: {
      loyalty_card_id: loyalty.cardId,
      // The cashier chose not to email this sale's ticket to the card's address.
      ticket_email_skip: body.skipTicketEmail === true,
      ...(onAccount ? { request_scope: orderRequestScope("pos-account", body) } : {}),
      subtotal: pricing.subtotal, service_fee: pricing.serviceFee, tip: pricing.tip,
      tax_pct: Number(restaurant.tax_pct) || 0, discount: pricing.discount, total: pricing.total,
      promo_detail: pricing.discount > 0 ? { item: pricing.itemDiscount, promos: pricing.promoDiscount, coupon: 0 } : null,
      currency: restaurant.currency, items: orderItemsWithRevenue(verified, pricing), note: capNote(body.note) ?? null,
      customer_name: capName(body.customerName) ?? null,
    },
  };
  // Nothing of this reaches Stripe, so there is no application fee to take:
  // the subscription is what pays for the till (`platform_fee` is 0 in SQL).
  const { data: ticket, error } = onAccount
    ? await db.rpc("ring_pos_account_v5", { ...common, p_account: body.accountId })
    : saldoQuote !== undefined
    ? await db.rpc("ring_pos_saldo_sale_v1", {
        ...common, p_quote: saldoQuote, p_user: spender, p_cash_shift: cashShift,
        p_method: method === "saldo" ? null : method,
        p_terminal: method === "card" ? terminalRef(body.terminalRef) : null,
      })
    : await db.rpc("ring_pos_sale_v5", {
        ...common, p_method: method, p_cash_shift: cashShift,
        p_terminal: method === "card" ? terminalRef(body.terminalRef) : null,
      });
  // The transaction owns cleanup: a lost response may already have committed.
  if (error?.code === RESTAURANT_CLOSING_CODE) return await guard.refuseClosing();
  if (error?.code === ORDER_CATALOG_CHANGED_CODE) return await guard.refuseCatalogChanged();
  if (error?.code === RESTAURANT_SUSPENDED_CODE) {
    return await apiError("apiErr.restaurantSuspended", 409, undefined, { held: !onAccount });
  }
  const refusedSaldo = saldoQuote !== undefined ? saldoRefusal(error) : null;
  if (refusedSaldo) return await spendRefusal(refusedSaldo);
  if (error || !ticket) return await apiError("apiErr.orderCreate", 503);
  if (ticket.outcome === "stock") {
    return await guard.refuseShortStock(parseReserveResult(ticket).short);
  }
  if (ticket.outcome !== "settled") {
    // Every account refusal is final, including the currency one: answered
    // as `held`, the till kept the refused account request and sent it
    // again even when the cashier then chose cash.
    if (onAccount && ["limit", "limit_currency", "limit_unapproved", "closed", "stale", "paying", "partly_paid", "mixed_currency"].includes(ticket.outcome)) {
      return await chargeRefusal(ticket as Exclude<ChargeResult, { outcome: "charged" }>, restaurant.currency);
    }
    // A reference that belongs to another order, here or anywhere: refused,
    // and nothing about that order is said.
    if (ticket.outcome === "conflict") return await apiError("apiErr.retryConflict", 409);
    // A ticket that exists but is not settled yet: not a refusal of the sale —
    // the device keeps it and sends it again (`held`).
    return await apiError("apiErr.posUnsettled", 409, undefined, { held: true });
  }
  if (parseReserveResult({ ok: true, low: ticket.low }).low.some(w => w.stock === 0)) invalidatePublicMenu(actor.restaurantId);
  if (ticket.repeat) return NextResponse.json({ ...ticket, code: orderCode(ticket.orderId) });
  const order = { id: ticket.orderId as string };
  // The cashier's name goes on the ticket (owner, 2026-12-08).
  await recordOrderTaker(db, actor.restaurantId, order.id, actor.email);
  if (restaurant.low_stock_alerts_enabled) {
    await raiseStockNotifications(actor.restaurantId, parseReserveResult({ ok: true, low: ticket.low }).low);
  }
  if (onAccount) {
    await logEvent({ restaurantId: actor.restaurantId, actor: actor.email, entity: "account", action: "charged",
      orderIds: [order.id],
      detail: logDetail({ name: ticket.onAccount.name, code: orderCode(order.id), amount: pricing.total.toFixed(2), owed: Number(ticket.onAccount.owed).toFixed(2) }) });
    return NextResponse.json({ ...ticket, code: orderCode(order.id) });
  }

  // Logged as money taken, not as an order created, because that is what it
  // is — and because the drawer and the ledger are reconciled against each
  // other. `pnpm money` compares `bill/paid` rows with the payments they
  // should match; filing a counter sale anywhere else made the two records of
  // the same cash disagree by exactly the counter's takings.
  const bySaldo = ticket.saldo as SaldoSettlement | undefined;
  if (bySaldo) await logSpend(actor, bySaldo, { code: orderCode(order.id) });
  else await logEvent({
    restaurantId: actor.restaurantId,
    actor: actor.email,
    entity: "bill",
    action: "paid",
    detail: logDetail({
      code: orderCode(order.id as string),
      amount: pricing.total.toFixed(2),
      method,
    }),
  });

  // "Do you want your receipt sent, or printed?" — whichever they answer,
  // `saleReceipt` handles it, and keeps no address.
  const { receipt, receiptHtml } = await saleReceipt({
    db,
    order: order as { id: string },
    verified,
    pricing,
    restaurant,
    // Two tenders have no single name, as a table paid in parts has none.
    method: bySaldo && bySaldo.rest_cents > 0 ? null : method,
    body,
  });

  return NextResponse.json({
    orderId: order.id,
    code: orderCode(order.id as string),
    total: pricing.total,
    currency: restaurant.currency, method,
    ...(bySaldo ? { saldo: settlementAnswer(bySaldo) } : {}),
    // What the device waits for before it lets go of its held copy.
    settled: true,
    receipt,
    receiptHtml,
    // So the screen can stop telling a cashier to call somebody who is already
    // walking away with their drink.
    handedOver: handedOverAtOnce,
  });
}
