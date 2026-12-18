import type Stripe from "stripe";
import { stripeRefusedOutright } from "@/lib/platform-fee";
import type { SaldoDb } from "./call";
import { bindOnlineLoad, expireOnlineLoad, type SaldoFunding } from "./loads";

/** The Checkout page lives 35 minutes; its reservation outlives it so a late capture still fits. */
export const ONLINE_SESSION_MINUTES = 35;
export const ONLINE_RESERVATION_MINUTES = 120;

/** What the diner reads on Stripe's page for a top-up. */
const PRODUCT_NAME = "Recarga de saldo";

/**
 * The exact Checkout request of one online load, frozen with the attempt so
 * recovery can replay it under the same idempotency key. A direct charge on
 * the restaurant's connected account, in MXN, with no TableTap fee (owner
 * decision: no fee on top-ups). The way back carries no card code.
 */
export function onlineLoadParams(p: { fundingId: string; restaurantId: string; amountCents: number; origin: string }):
  Stripe.Checkout.SessionCreateParams & { expires_at: number } {
  const metadata = { saldo_funding: p.fundingId, restaurant_id: p.restaurantId };
  return {
    mode: "payment",
    payment_method_types: ["card"],
    line_items: [{ quantity: 1, price_data: { currency: "mxn", unit_amount: p.amountCents, product_data: { name: PRODUCT_NAME } } }],
    success_url: `${p.origin}/rewards?saldo=loaded`,
    cancel_url: `${p.origin}/rewards?saldo=cancelled`,
    expires_at: Math.floor(Date.now() / 1000) + ONLINE_SESSION_MINUTES * 60,
    metadata,
    payment_intent_data: { metadata },
  };
}

export const onlineLoadIdempotencyKey = (fundingId: string): string => `saldo-load-${fundingId}`;

/** Ask Stripe for the attempt's page: the frozen request under its own key, so a replay gets the same session. */
export function requestOnlineLoadSession(client: Stripe, fundingId: string, stripeAccount: string,
  params: Stripe.Checkout.SessionCreateParams): Promise<Stripe.Checkout.Session> {
  return client.checkout.sessions.create(params, { stripeAccount, idempotencyKey: onlineLoadIdempotencyKey(fundingId) });
}

export class OnlineLoadRefused extends Error {
  constructor(cause: unknown) { super("Stripe refused the saldo top-up checkout", { cause }); }
}

/**
 * Open (or reopen, unchanged) the attempt's Checkout page and bind its session
 * before anybody sees the URL. Stripe refusing outright cancels the attempt;
 * a bind that fails leaves it pending for recovery, which replays the same
 * request and gets the same session back.
 */
export async function openOnlineLoadSession(db: SaldoDb, client: Stripe, restaurantId: string, funding: SaldoFunding):
  Promise<Stripe.Checkout.Session> {
  const account = funding.stripe_account_id!;
  let session: Stripe.Checkout.Session;
  try {
    session = await requestOnlineLoadSession(client, funding.funding_id, account, funding.stripe_params!);
  } catch (error) {
    // Only a refusal outright means no page exists; anything else is left to recovery.
    if (!stripeRefusedOutright(error)) throw error;
    await expireOnlineLoad(db, restaurantId, funding.funding_id,
      { sessionId: null, stripeAccount: account, livemode: funding.livemode! }, "checkout refused");
    throw new OnlineLoadRefused(error);
  }
  const bound = await bindOnlineLoad(db, restaurantId, funding.funding_id, session.id);
  if (!bound.ok) throw new Error(`Could not bind the saldo checkout: ${bound.refusal ?? bound.error}`);
  return session;
}
