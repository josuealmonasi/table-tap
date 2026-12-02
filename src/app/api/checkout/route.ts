import { randomUUID } from "node:crypto";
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
import { COUPON_CHANGED_SQLSTATE, couponQuote, releaseCoupon, toAppliedCoupon } from "@/lib/coupon-service";
import { isRoomLimited, isTableLimited } from "@/lib/rate-limit";
import { toCartPromos } from "@/lib/promotions";
import { raiseStockNotifications, releaseStock } from "@/lib/stock-service";
import { claimCheckoutCoupon, logCheckoutCoupon } from "@/lib/checkout/claim-coupon";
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
import { dinerOrderRefusal, insertDinerOrder, refuseDinerOrder } from "@/lib/checkout/diner-order";
import { getLocale } from "@/lib/i18n/server";
import { siteOrigin } from "@/lib/site-origin";

export const runtime = "nodejs";

// POST /api/checkout — body: `CheckoutBody`.
// Creates a pending order, then a Stripe Checkout Session, and returns its URL.
// A pay-later order goes straight to the kitchen and returns no URL.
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
    const { restaurantId, tableId, items, couponCode, payLater } = body;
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

    const ref = uuidOf(body.ref);
    if (body.ref !== undefined && !ref) return await apiError("apiErr.invalidRequest", 400);
    const hash = memberHash(req);
    const surface = `checkout:${tableId ?? ""}:${hash ?? ""}`;
    const intent = payLater && ref ? { restaurantId, ref, scope: orderRequestScope(surface, body), legacyScope: surface } : null;
    // Keep deferred scopes unchanged: saved intents must still match. Only a
    // pay-now scope adds the mode, so it cannot resume a deferred order.
    const cardScope = !payLater && ref ? orderRequestScope(`${surface}:payLater:false`, body) : null;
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
      restaurantId, ref, scope: cardScope, stripeAccount: restaurant.stripe_account_id,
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

    // The code is re-checked here from the DB, and its use reserved
    // (`claimCheckoutCoupon`); a refusal is answered as it is.
    const claim = await claimCheckoutCoupon(restaurantId, couponCode, base.subtotal, deferred && !intent);
    if ("refused" in claim) return claim.refused;
    const coupon = claim.coupon;

    const pricing = coupon ? priceWith(toAppliedCoupon(coupon)) : base;

    // Never more than the diner reviewed. A cart restored from before a price
    // rise showed MX$80 and a pay-later order went to the kitchen at MX$100
    // (A2, end-to-end review). Refused with today's prices, so the cart can
    // show them; nothing is reserved yet but the coupon, which goes back.
    const changed = await guard.reviewedTotal(pricing.total, body.reviewedTotal, async () => {
      if (coupon && deferred && !intent) await releaseCoupon(coupon.id);
    });
    if (changed) return changed;

    /** Set once the stock is ours, so the undo below knows to hand it back. */
    let stockReservationId: string | null = null;
    /** Our fee, reserved under the month's ceiling: given back with the rest. */
    let fee: FeeHold = NO_FEE;

    /** Give back what this checkout reserved when it doesn't complete. */
    const undoClaim = async () => {
      if (coupon && deferred && !intent) await releaseCoupon(coupon.id);
      if (stockReservationId) await releaseStock(restaurantId, stockReservationId);
      await releaseFee(fee.id);
    };
    held.hold(undoClaim);

    if (pricing.total > 0) fee = await checkoutFee(restaurantId, plan, deferred, pricing.subtotal);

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

    if (intent) {
      const result = await writeOrderIntent(intent, {
        order: checkoutOrderRow({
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
          customerName: body.customerName,
        }),
        lines: verified, inventory: Boolean(plan && can(plan.limits, "inventory")),
        // The minimum spend is judged on the subtotal before the coupon, as
        // claimCheckoutCoupon judged it: the order's own subtotal is after it,
        // and a MX$10 coupon with a MX$100 minimum on MX$100 was refused.
        threshold: Number(restaurant.low_stock_threshold) || 0,
        coupon: coupon ? couponQuote(coupon, base.subtotal) : null,
        // A table order is saved only into its open sitting, and only while
        // this phone may order on the bill (2026-11-26).
        dinerMember: sessionId && member ? member : undefined,
      });
      if ("closing" in result) {
        await held.giveBack();
        return await guard.refuseClosing();
      }
      const refused = dinerOrderRefusal(result);
      if (refused) {
        await held.giveBack();
        return await refuseDinerOrder(refused);
      }
      if (result.conflict) return await apiError("apiErr.retryConflict", 409);
      if (result.counterFull) {
        await held.giveBack();
        return await apiError("apiErr.counterPayLaterFull", 409);
      }
      if (result.couponChanged) return NextResponse.json({ couponReason: "changed" }, { status: 409 });
      if (result.couponReason) return NextResponse.json({ couponReason: result.couponReason }, { status: 409 });
      if (result.short) return await guard.refuseShortStock(result.short);
      held.handOver();
      if (!result.repeat && restaurant.low_stock_alerts_enabled) await raiseStockNotifications(restaurantId, result.low ?? []);
      return NextResponse.json({ orderId: result.orderId, sessionId: result.sessionId, deferred: true });
    }

    // Take the stock this order needs before asking anyone for money.
    //
    // Counting down only once the payment lands would let two tables each be
    // sold the last portion while both sit on a Stripe page — so the count
    // moves here, and the webhook's abandon handler gives it back when the
    // payment never happens.
    const reservation = await guard.reserveStock(Number(restaurant.low_stock_threshold) || 0);
    if (!reservation.ok) {
      await held.giveBack();
      return await guard.refuseShortStock(reservation.short);
    }
    stockReservationId = reservation.reservationId;

    // Older phones have no reference and insert here. This last count bounds
    // abuse; referenced orders count atomically under the restaurant lock.
    if (deferred && !tableId) {
      const { data: full, error } = await supabase.rpc("counter_pay_later_full", { p_restaurant: restaurantId });
      if (error || typeof full !== "boolean") throw new Error("Could not check unpaid counter orders");
      if (full) {
        await held.giveBack();
        return await apiError("apiErr.counterPayLaterFull", 409);
      }
    }

    // Create the pending order first so the webhook can find it.
    const row = {
      stock_managed: true,
      stock_reservation_id: stockReservationId,
      ...(cardRetry ? { request_ref: ref, request_scope: cardScope } : {}),
      ...checkoutOrderRow({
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
        customerName: body.customerName,
      }),
    };
    if (!deferred) {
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
      });

      // Once sent, only a definite refusal lets this request give its holds
      // back. A timeout might have committed and handed them to recovery.
      let keepHolds = true;
      held.hold(async () => { if (!keepHolds) await undoClaim(); });
      const written = await writeCardOpening(row, member, attempt,
        coupon ? { ...couponQuote(coupon, base.subtotal), amount: pricing.couponDiscount } : null);
      if (!written.id || written.error) {
        keepHolds = !written.refusal && !written.couponUnavailable && !written.retry && !cardOpeningRolledBack(written.error?.code);
        await held.giveBack();
        if (written.refusal) return await refuseDinerOrder(written.refusal);
        if (written.error?.code === RESTAURANT_CLOSING_CODE) return await guard.refuseClosing();
        if (written.error?.code === COUPON_CHANGED_SQLSTATE || written.couponUnavailable) {
          return NextResponse.json({ couponReason: written.couponUnavailable ? "limitReached" : "changed" }, { status: 409 });
        }
        if (cardRetry && (written.retry ||
          (written.error?.code === "23505" && written.error.message.includes("orders_request_once")))) {
          return (await resumePayNowCheckout(cardRetry)) ?? await apiError("apiErr.retryConflict", 409);
        }
        return await apiError("apiErr.orderCreate", 500);
      }
      held.handOver();

      const alerts = checkoutStockAlerts(restaurantId, restaurant.low_stock_alerts_enabled ? reservation.low : []);
      await alerts.raise();
      try {
        const { stripe } = await import("@/lib/stripe");
        const session = await openCardSession(stripe, attempt);
        if (session.status !== "open" || !session.url) return await apiError("apiErr.checkoutOpening", 409);
        return NextResponse.json({ url: session.url, orderId: written.id, sessionId });
      } catch (error) {
        const cause = error instanceof CardSessionRefused ? error.cause : null;
        if (stripeRefusedOutright(cause) && typeof cause === "object" && cause !== null
          && "code" in cause && cause.code === "amount_too_small") {
          // An immutable total below Stripe's minimum cannot open a page.
          await retirePayNowAttempt(attempt.id, written.id, null);
          await alerts.clear();
          return await apiError("apiErr.belowCardMinimum", 400);
        }
        throw error;
      }
    }

    // Older pay-later phones have no reference. The table insert still holds
    // its sitting while it writes, and the counter has no sitting to lock.
    let order: { id: string } | null = null;
    let oErr: { code?: string; message: string } | null = null;
    if (sessionId && member) {
      const inserted = await insertDinerOrder(restaurantId, row, member, true);
      if (inserted.refusal) {
        await held.giveBack();
        return await refuseDinerOrder(inserted.refusal);
      }
      order = inserted.id ? { id: inserted.id } : null;
      oErr = inserted.error;
    } else {
      const counter = await supabase.from("orders").insert(row).select("id").single();
      order = counter.data;
      oErr = counter.error;
    }

    if (oErr || !order) {
      await held.giveBack();
      if (oErr?.code === RESTAURANT_CLOSING_CODE) return await guard.refuseClosing();
      return await apiError("apiErr.orderCreate", 500);
    }
    held.handOver();
    if (restaurant.low_stock_alerts_enabled) await raiseStockNotifications(restaurantId, reservation.low);
    await logCheckoutCoupon(restaurantId, coupon, order.id, pricing.couponDiscount, true);
    return NextResponse.json({ orderId: order.id, deferred: true, sessionId });
  } catch (err) {
    console.error("checkout error", err);
    await held.giveBack();
    return await apiError("apiErr.checkoutFailed", 500);
  }
}
