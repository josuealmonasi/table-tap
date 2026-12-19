import type Stripe from "stripe";
import { feeMetadata, type FeeHold } from "@/lib/platform-fee";
import { recordDinerCheckout, stripeLiveMode } from "@/lib/diner-checkout";

export interface CardSessionInput {
  stripeAccount: string;
  lineItems: Stripe.Checkout.SessionCreateParams.LineItem[];
  amountOffCents: number;
  amountCents: number;
  couponCode: string | null;
  currency: string;
  origin: string;
  orderId: string;
  restaurantId: string;
  tableId: string | null;
  fee: FeeHold;
  /** Order ahead: the way back from Stripe keeps the mode. Settlement reads it from the order. */
  pickup?: boolean;
}

export interface CardOpening {
  id: string;
  restaurant_id: string;
  stripe_account_id: string;
  currency: string;
  amount_cents: number;
  order_ids: string[];
  idempotency_key: string;
  livemode: boolean;
  metadata: Record<string, string>;
  stripe_params: {
    session: Stripe.Checkout.SessionCreateParams & { expires_at: number };
    discount: Stripe.CouponCreateParams | null;
  };
}

/** Frozen with the pending order. Both provider requests can be replayed unchanged. */
export function cardOpening(p: CardSessionInput): CardOpening {
  const metadata = { restaurant_id: p.restaurantId, order_id: p.orderId, ...feeMetadata(p.fee, p.restaurantId) };
  return {
    id: p.orderId, restaurant_id: p.restaurantId, stripe_account_id: p.stripeAccount,
    currency: p.currency.toUpperCase(), amount_cents: p.amountCents, order_ids: [p.orderId],
    idempotency_key: `checkout-${p.orderId}`, livemode: stripeLiveMode(), metadata,
    stripe_params: {
      session: {
        mode: "payment",
        // This route settles immediately and takes stock before opening the page.
        payment_method_types: ["card"],
        line_items: p.lineItems,
        success_url: `${p.origin}/order/${p.orderId}?paid=1`,
        cancel_url: `${p.origin}/r/${p.restaurantId}${p.tableId ? `/t/${p.tableId}` : ""}?cancelled=1${p.pickup ? "&pickup=1" : ""}`,
        // Stripe requires at least 30 minutes. Leave time to replay after the
        // webhook grace period, while keeping an absolute end even on retry.
        expires_at: Math.floor(Date.now() / 1000) + 35 * 60,
        metadata,
        ...(p.amountCents > 0 ? { payment_intent_data: {
          metadata, ...(p.fee.cents > 0 ? { application_fee_amount: p.fee.cents } : {}),
        } } : {}),
      },
      discount: p.amountOffCents > 0 ? {
        amount_off: p.amountOffCents, currency: p.currency, duration: "once",
        name: p.couponCode ? `Coupon ${p.couponCode}` : "Discount",
      } : null,
    },
  };
}

export class CardSessionRefused extends Error {
  constructor(cause: unknown) { super("Stripe refused the single-order checkout", { cause }); }
}

/** Never expose the URL until our saved attempt is bound to the provider ID. */
export async function openCardSession(client: Stripe, attempt: CardOpening): Promise<Stripe.Checkout.Session> {
  const { session: params, discount } = attempt.stripe_params;
  const options = { stripeAccount: attempt.stripe_account_id };
  let session: Stripe.Checkout.Session;
  // A refused discount means no page was ever requested: the same as a refused page.
  try {
    const coupon = discount ? await client.coupons.create(discount, {
      ...options, idempotencyKey: `${attempt.idempotency_key}-discount`,
    }) : null;
    session = await client.checkout.sessions.create(
      { ...params, ...(coupon ? { discounts: [{ coupon: coupon.id }] } : {}) },
      { ...options, idempotencyKey: attempt.idempotency_key },
    );
  } catch (error) { throw new CardSessionRefused(error); }
  await recordDinerCheckout(session, {
    restaurantId: attempt.restaurant_id, stripeAccount: attempt.stripe_account_id, currency: attempt.currency,
    amountCents: attempt.amount_cents, orderIds: attempt.order_ids, attemptId: attempt.id,
  });
  return session;
}

/** A card session as Stripe has it now, for a retry of the request that opened it. */
export async function readCardSession(sessionId: string, stripeAccount: string): Promise<{ status: string | null; url: string | null }> {
  const { stripe } = await import("@/lib/stripe");
  const session = await stripe.checkout.sessions.retrieve(sessionId, {}, { stripeAccount });
  return { status: session.status, url: session.url };
}
