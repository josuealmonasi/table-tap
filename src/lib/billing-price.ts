import type Stripe from "stripe";
import { stripe } from "@/lib/stripe";
import { planLabel, type PlanLimits } from "@/lib/plan";
import { registerSubscriptionPrice } from "@/lib/subscription-price";
import { intervalPrice, type BillingInterval } from "@/lib/plan-interval";

// Catalog numbers are pesos. The menu's currency never prices a subscription.
export const BILLING_CURRENCY = "mxn";
/** The Stripe Price for this plan. `monthly` is the month's price the plan screen showed. */
export async function checkoutPrice(
  limits: PlanLimits, monthly: number, interval: BillingInterval,
): Promise<Stripe.Checkout.SessionCreateParams.LineItem & { price: string }> {
  const cents = Math.round(intervalPrice(monthly, interval) * 100);
  // A configured Price is the monthly one; a year is always built from the catalogue.
  if (limits.stripe_price_id && interval === "month") {
    const price = await stripe.prices.retrieve(limits.stripe_price_id);
    if (price.currency !== BILLING_CURRENCY || price.recurring?.interval !== "month" || price.recurring.interval_count !== 1 || !price.active) {
      throw new Error("Billing price must be an active monthly MXN price");
    }
    // A configured Price for any other amount would charge what nobody was shown.
    if (price.unit_amount !== cents) {
      throw new Error("Billing price does not match the price shown on the plan screen");
    }
    await registerSubscriptionPrice(price.id, limits.plan);
    return { price: price.id, quantity: 1 };
  }
  // The catalogue lives in our database, so a tier with no Stripe Price of
  // its own is still buyable: the line item is built from the same number
  // the plan screen showed them.
  const price = await stripe.prices.create({
    currency: BILLING_CURRENCY, unit_amount: cents,
    recurring: { interval },
    product_data: { name: `TableTap ${planLabel(limits.plan)}` },
  }, { idempotencyKey: `tt-plan-${limits.plan}-${interval}-${cents}`, timeout: 30000, maxNetworkRetries: 1 });
  await registerSubscriptionPrice(price.id, limits.plan);
  return { quantity: 1, price: price.id };
}
