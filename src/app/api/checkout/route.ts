import { randomUUID } from "node:crypto";
import { ORDER_CATALOG_CHANGED_CODE } from "@/lib/order-catalog";
import { invalidatePublicMenu } from "@/lib/public-menu-cache";
import { RESTAURANT_CLOSING_CODE } from "@/lib/restaurant-suspension";
import { orderRequestScope } from "@/lib/order-request";
import { NextRequest, NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { jsonBody } from "@/lib/json-body";
import { tableOf } from "@/lib/table-guard";
import { requestTableMember } from "@/lib/table-membership";
import { memberHash } from "@/lib/table-member-cookie";
import { createAdminClient } from "@/lib/supabase/admin";
import { can } from "@/lib/plan";
import { priceCart, type AppliedCoupon } from "@/lib/pricing";
import { guardOrder } from "@/lib/order-guard";
import { COUPON_CHANGED_SQLSTATE, couponQuote, toAppliedCoupon } from "@/lib/coupon-service";
import { isCouponGuessLimited, isPickupLimited, isRoomLimited, isTableLimited, pickupClientKey } from "@/lib/rate-limit";
import { PICKUP_SCOPE, pickupContact, pickupIntake, refusePickup } from "@/lib/checkout/pickup";
import { toCartPromos } from "@/lib/promotions";
import { raiseStockNotifications } from "@/lib/stock-service";
import { claimCheckoutCoupon } from "@/lib/checkout/claim-coupon";
import { checkoutLineItems } from "@/lib/checkout/line-items";
import { cardOpening, CardSessionRefused, openCardSession } from "@/lib/checkout/card-session";
import { cardOpeningRolledBack, writeCardOpening } from "@/lib/checkout/paynow-opening-write";
import { retirePayNowAttempt } from "@/lib/checkout/paynow-attempt";
import { resumePayNowCheckout } from "@/lib/checkout/paynow-retry";
import { checkoutTip, type CheckoutBody } from "@/lib/checkout/checkout-body";
import { checkoutOrderRow } from "@/lib/checkout/order-row";
import { checkoutFee } from "@/lib/checkout/app-fee";
import { NO_FEE, releaseFee, stripeRefusedOutright, type FeeHold } from "@/lib/platform-fee";
import { checkoutStockAlerts } from "@/lib/checkout/stock-alerts";
import { checkoutHold } from "@/lib/checkout/hold";
import { uuidOf } from "@/lib/costs/guard";
import { readOrderIntent, writeOrderIntent } from "@/lib/order-intent";
import { dinerOrderRefusal, refuseDinerOrder } from "@/lib/checkout/diner-order";
import { getLocale } from "@/lib/i18n/server";
import { siteOrigin } from "@/lib/site-origin";

export const runtime = "nodejs";

// POST /api/checkout — body: `CheckoutBody`.
// Creates a pending order, then a Stripe Checkout Session, and returns its URL.
// A pay-later order goes straight to the kitchen and returns no URL. A pickup
// (`fulfilment: "pickup"`) is always paid here by card, has no table, and is
// written with who collects it (`create_pickup_order_v2`).
export async function POST(req: NextRequest) {
  const held = checkoutHold();
  try {
    // Throttle abusive callers before we create any orders or Stripe sessions:
    // the room behind this address first, then — once the body says which —
    // the table (`isRoomLimited`).
    if (await isRoomLimited(req, "checkout", 10)) {
      return await apiError("apiErr.tooManyAttempts", 429);
    }

    const body = await jsonBody<CheckoutBody>(req);
    if (!body) return await apiError("apiErr.invalidRequest", 400);
    const { tableId, items, couponCode, payLater } = body;
    // A pickup's restaurant is a canonical UUID: the per-restaurant limiter and
    // the per-client cap key on it, and another spelling of the same id
    // (no hyphens, braces, upper case) would open a second allowance.
    const isPickup = body.fulfilment === "pickup";
    const restaurantId = isPickup ? uuidOf(body.restaurantId)?.toLowerCase() ?? "" : body.restaurantId;
    if (await isTableLimited(req, "checkout", typeof tableId === "string" ? tableId : null, 10)) {
      return await apiError("apiErr.tooManyAttempts", 429);
    }
    const { tipPct, tipAmount } = checkoutTip(body);

    if (!restaurantId || !items?.length) {
      return await apiError("apiErr.orderData", 400);
    }
    // A UUID before a scope is built from it: «T:H» as a table made an old
    // scope read as a saved order's new one (cross-review of batch 5).
    if (tableId != null && !uuidOf(tableId)) return await apiError("apiErr.orderData", 400);

    // Order ahead: prepaid online, no table, and somebody to call. Asked before
    // anything is read or reserved; the address is limited per restaurant and
    // refused when the limiter cannot count.
    if (body.fulfilment !== undefined && body.fulfilment !== "standard" && body.fulfilment !== "pickup") {
      return await apiError("apiErr.orderData", 400);
    }
    const pickup = isPickup ? pickupContact(body.pickup) : null;
    const pickupClient = isPickup ? pickupClientKey(req, restaurantId) : null;
    if (isPickup) {
      if (!pickup) return await apiError("apiErr.pickupDetails", 400);
      if (tableId != null || payLater) return await apiError("apiErr.orderData", 400);
      if (await isPickupLimited(req, restaurantId)) return await apiError("apiErr.tooManyAttempts", 429);
    }

    const ref = uuidOf(body.ref);
    if (body.ref !== undefined && !ref) return await apiError("apiErr.invalidRequest", 400);
    const hash = memberHash(req);
    const surface = `checkout:${tableId ?? ""}:${hash ?? ""}`;
    const intent = payLater && ref ? { restaurantId, ref, scope: orderRequestScope(surface, body), legacyScope: surface } : null;
    // Keep deferred scopes unchanged: saved intents must still match. Only a
    // pay-now scope adds the mode, so it cannot resume a deferred order; a
    // pickup adds its mode and timing, never who collects it (a waiter can
    // read the scope). A retry with other contact details is refused against
    // the pickup's private row instead (`resumePayNowCheckout`).
    const cardMode = `${surface}:payLater:false${pickup ? `:${PICKUP_SCOPE}` : ""}`;
    const cardScope = !payLater && ref ? orderRequestScope(cardMode, body) : null;
    if (intent) {
      const previous = await readOrderIntent(intent);
      if (previous?.conflict) return await apiError("apiErr.retryConflict", 409);
      if (previous) return NextResponse.json({ ...previous, deferred: true });
    }
    const supabase = createAdminClient();

    // Re-fetch the restaurant to get the authoritative service % and currency.
    const { data: restaurant, error: rErr } = await supabase
      .from("restaurants")
      .select(
        "id, currency, service_pct, service_enabled, accepting_orders, suspended_at, closing_at, tax_pct, stripe_account_id, stripe_charges_enabled, allow_pay_later, low_stock_alerts_enabled, low_stock_threshold",
      )
      .eq("id", restaurantId)
      .single();

    if (rErr || !restaurant) {
      return await apiError("apiErr.restaurantNotFound", 404);
    }

    const cardRetry = cardScope && ref ? {
      restaurantId, ref, scope: cardScope, stripeAccount: restaurant.stripe_account_id, pickup,
    } : null;
    if (cardRetry) {
      const previous = await resumePayNowCheckout(cardRetry);
      if (previous) return previous;
    }

    // Every precondition of a new order, in the diner's order (ORDER_CHANNELS).
    // A pause or suspension may have started after the diner opened the menu;
    // Caja takes the order at the register; a retained table after a
    // downgrade grants no new table orders; a menu switched off, or outside
    // its hours, stops being orderable. Existing bills stay payable elsewhere.
    const guard = guardOrder({ channel: "diner", restaurantId });
    const closed = await guard.state(supabase, restaurant, { tableId });
    if (closed) return closed;
    const plan = guard.plan;
    // The tier, the switch, card payments and the pickup hours, from the same
    // function the writer asks again under the money lock (`pickup_intake_v1`).
    if (pickup) {
      const refusal = await pickupIntake(supabase, restaurantId);
      if (refusal) return await refusePickup(refusal);
    }

    // The table must belong to this restaurant, or the sitting it opens blocks
    // another venue's diners. Asked before anything is reserved: after the
    // coupon claim, this answer once kept a use nobody spent.
    const table = tableId ? await tableOf(restaurantId, tableId) : null;
    if (tableId && !table) {
      return await apiError("apiErr.tableNotFound", 404);
    }

    // Check an occupied table before reserving anything. Empty-table races
    // are decided under the table lock below, with any claims returned if
    // another phone opened the sitting while this cart was being checked.
    if (tableId && !hash) return await apiError("apiErr.tableJoin", 403);

    const waiting = tableId && hash ? await requestTableMember(restaurantId, tableId, hash) : null;
    if (waiting?.status === "full") return await apiError("apiErr.tableJoinFull", 429);
    if (waiting && (waiting.status === "pending" || waiting.status === "rejected")) {
      return await apiError("apiErr.tableJoin", 403);
    }

    // Pay later is decided from the database and the plan; a card needs a
    // connected Stripe account to send the money to. The owner completes
    // onboarding in Settings → Payments; a deferred order takes no card here.
    const payable = await guard.method({ payLater, restaurant });
    if (payable.refused) return payable.refused;
    const { deferred } = payable;

    // The cart from the database: promotions too, so a combo's price and a
    // quantity deal's terms are never the client's to decide, and the
    // card path's lower line ceiling (Stripe takes 100 line items).
    const result = await guard.lines(items);
    if (result.refused) return result.refused;
    const cartPromos = toCartPromos(result.promotions);
    const verified = result.lines;

    // THE authoritative price. Same function the customer's cart ran, but fed
    // DB-verified prices — so the amount charged is never the client's opinion.
    // It also caps an exact tip at the subtotal (guards fat fingers and abuse).
    const priceWith = (coupon: AppliedCoupon | null) =>
      priceCart({
        items: verified,
        servicePct: restaurant.service_pct,
        serviceEnabled: restaurant.service_enabled,
        tipPct,
        tipAmount,
        coupon,
        promos: cartPromos,
      });

    // Price once without the coupon: that subtotal is what its minimum-spend
    // rule is judged against.
    const base = priceWith(null);

    if (typeof couponCode === "string" && couponCode.trim() && await isCouponGuessLimited(req)) {
      return await apiError("apiErr.tooManyRequests", 429);
    }
    // Check the code from the DB. Its use is redeemed in the transaction that
    // saves the order: the pay-later ticket, or the pending card order with its
    // frozen Stripe request (create_pay_now_order_v1).
    const claim = await claimCheckoutCoupon(restaurantId, couponCode, base.subtotal, false);
    if ("refused" in claim) return claim.refused;
    const coupon = claim.coupon;

    const pricing = coupon ? priceWith(toAppliedCoupon(coupon)) : base;

    // Never more than the diner reviewed. A cart restored from before a price
    // rise showed MX$80 and a pay-later order went to the kitchen at MX$100
    // (A2, end-to-end review). Refused with today's prices, so the cart can
    // show them; nothing is reserved yet but the coupon, which goes back.
    const changed = await guard.reviewedTotal(pricing.total, body.reviewedTotal, async () => {});
    if (changed) return changed;
    // Prepaid means paid: a pickup with nothing to charge would reach the
    // kitchen with no payment behind it. Nothing is reserved yet.
    if (pickup && pricing.total <= 0) return await apiError("apiErr.pickupNeedsPayment", 409);

    /** Our fee, reserved under the month's ceiling: given back with the rest. */
    let fee: FeeHold = NO_FEE;

    /** Give back what this checkout reserved when it doesn't complete. */
    const undoClaim = async () => {
      await releaseFee(fee.id);
    };
    if (!deferred) held.hold(undoClaim);

    if (!deferred && pricing.total > 0) fee = await checkoutFee(restaurantId, plan, deferred, pricing.subtotal);

    // Which sitting this order belongs to. A dine-in order needs admission;
    // a counter order has no table and no sitting.
    const admission = tableId && hash ? await requestTableMember(restaurantId, tableId, hash, true, !deferred) : null;
    if (admission && admission.status !== "approved") {
      await held.giveBack();
      if (admission.status === "full") return await apiError("apiErr.tableJoinFull", 429);
      return await apiError("apiErr.tableJoin", 403);
    }
    const sessionId = admission?.sessionId ?? null;
    const member = admission?.diner ?? null;
    if (tableId && (!sessionId || !member)) {
      await held.giveBack();
      return await apiError("apiErr.sessionGone", 409);
    }

    const orderRow = checkoutOrderRow({
      restaurantId,
      table,
      sessionId,
      diner: admission?.diner ?? body.diner,
      deferred,
      pricing,
      taxPct: Number(restaurant.tax_pct) || 0,
      couponCode: coupon?.code ?? null,
      currency: restaurant.currency,
      verified,
      note: body.note,
      customerName: pickup ? pickup.name : body.customerName,
    });
    const stock = {
      lines: verified, inventory: Boolean(plan && can(plan.limits, "inventory")),
      threshold: Number(restaurant.low_stock_threshold) || 0, catalogRevision: result.catalogRevision,
    };

    if (deferred) {
      // Older phones can send without a client reference. They still use the
      // transactional writer, so a lost reply cannot return a spent coupon.
      const order = await writeOrderIntent(intent ?? { restaurantId, ref: randomUUID(), scope: surface }, {
        ...stock, order: orderRow,
        coupon: coupon ? couponQuote(coupon, base.subtotal) : null,
        dinerMember: sessionId && member ? member : undefined,
      });
      if ("closing" in order) return await guard.refuseClosing();
      if ("catalogChanged" in order) return await guard.refuseCatalogChanged();
      const refused = dinerOrderRefusal(order);
      if (refused) return await refuseDinerOrder(refused);
      if (order.conflict) return await apiError("apiErr.retryConflict", 409);
      if (order.counterFull) return await apiError("apiErr.counterPayLaterFull", 409);
      if (order.couponChanged) return NextResponse.json({ couponReason: "changed" }, { status: 409 });
      if (order.couponReason) return NextResponse.json({ couponReason: order.couponReason }, { status: 409 });
      if (order.short) return await guard.refuseShortStock(order.short);
      held.handOver();
      if (order.low?.some(w => w.stock === 0)) invalidatePublicMenu(restaurantId);
      if (!order.repeat && restaurant.low_stock_alerts_enabled) await raiseStockNotifications(restaurantId, order.low ?? []);
      return NextResponse.json({ orderId: order.orderId, sessionId: order.sessionId, deferred: true });
    }

    const cur = restaurant.currency.toLowerCase();
    const attempt = cardOpening({
      stripeAccount: restaurant.stripe_account_id!,
      lineItems: checkoutLineItems({
        verified, currency: cur, serviceFee: pricing.serviceFee,
        servicePct: restaurant.service_enabled ? restaurant.service_pct : 0,
        tip: pricing.tip, locale: await getLocale(), tipPct: tipAmount !== null ? 0 : tipPct,
      }),
      amountCents: Math.round(pricing.total * 100),
      amountOffCents: Math.round((pricing.couponDiscount + pricing.promoDiscount) * 100),
      couponCode: coupon?.code ?? null,
      currency: cur, origin: siteOrigin(req), orderId: randomUUID(), restaurantId, tableId: tableId ?? null, fee,
      pickup: Boolean(pickup),
    });

    // The pending order, its stock, its coupon redemption and the frozen
    // Stripe request commit together before Stripe is called. Once sent, only
    // a definite refusal lets this request give its fee back: a timeout might
    // have committed and handed everything to recovery.
    let keepHolds = true;
    held.hold(async () => { if (!keepHolds) await undoClaim(); });
    const written = await writeCardOpening(
      { ...orderRow, ...(cardRetry ? { request_ref: ref, request_scope: cardScope } : {}) }, member, attempt,
      coupon ? { ...couponQuote(coupon, base.subtotal), amount: pricing.couponDiscount } : null, stock,
      // The language the ready email is written in (order ahead PR 5).
      pickup && pickupClient ? { contact: pickup, client: pickupClient, locale: await getLocale() } : null);
    if (!written.id || written.error) {
      keepHolds = !written.refusal && !written.short && !written.couponUnavailable && !written.retry
        && !written.pickupRefused && !cardOpeningRolledBack(written.error?.code);
      await held.giveBack();
      if (written.pickupRefused) return await refusePickup(written.pickupRefused);
      if (written.refusal) return await refuseDinerOrder(written.refusal);
      if (written.short) return await guard.refuseShortStock(written.short);
      if (written.error?.code === ORDER_CATALOG_CHANGED_CODE) return await guard.refuseCatalogChanged();
      if (written.error?.code === RESTAURANT_CLOSING_CODE) return await guard.refuseClosing();
      if (written.error?.code === COUPON_CHANGED_SQLSTATE || written.couponUnavailable) {
        return NextResponse.json({ couponReason: written.couponUnavailable ? "limitReached" : "changed" }, { status: 409 });
      }
      // Both requests can see no order. The unique reference picks one;
      // this loser's fee went back above before resuming the winner.
      if (cardRetry && (written.retry ||
        (written.error?.code === "23505" && written.error.message.includes("orders_request_once")))) {
        return (await resumePayNowCheckout(cardRetry)) ?? await apiError("apiErr.retryConflict", 409);
      }
      return await apiError("apiErr.orderCreate", 500);
    }
    held.handOver();

    const low = written.low ?? [];
    if (low.some(w => w.stock === 0)) invalidatePublicMenu(restaurantId);
    const alerts = checkoutStockAlerts(restaurantId, restaurant.low_stock_alerts_enabled ? low : []);
    await alerts.raise();
    try {
      const { stripe } = await import("@/lib/stripe");
      const session = await openCardSession(stripe, attempt);
      if (session.status !== "open" || !session.url) return await apiError("apiErr.checkoutOpening", 409);
      return NextResponse.json({ url: session.url, orderId: written.id, sessionId });
    } catch (error) {
      const cause = error instanceof CardSessionRefused ? error.cause : null;
      if (stripeRefusedOutright(cause)) {
        // Stripe made no page, so none can be paid: the order, its stock, the
        // coupon use and the fee go back together, as before the frozen request.
        await retirePayNowAttempt(attempt.id, written.id, null);
        if (low.some(w => w.stock === 0)) invalidatePublicMenu(restaurantId);
        await alerts.clear();
        if (typeof cause === "object" && cause !== null && "code" in cause && cause.code === "amount_too_small") {
          return await apiError("apiErr.belowCardMinimum", 400);
        }
      }
      throw error;
    }
  } catch (err) {
    console.error("checkout error", err);
    await held.giveBack();
    return await apiError("apiErr.checkoutFailed", 500);
  }
}
