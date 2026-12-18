import { priceCart } from "@/lib/pricing";
import { toCartPromos, type PromotionWithItems } from "@/lib/promotions";
import type { OrderLineItem } from "@/lib/types";

/** What a counter sale needs of its restaurant, read with the secret key. */
export const TILL_RESTAURANT = "id, name, currency, tax_pct, service_pct, service_enabled, timezone, low_stock_threshold, low_stock_alerts_enabled, suspended_at, closing_at";

/**
 * A counter sale's price. One place for the sale and for the saldo quote made
 * before it: the quote freezes this total, and a second way to add it up would
 * refuse every sale it disagreed with.
 *
 * No coupon: a code is the diner's to spend, not the till's to apply. The tip
 * and the service charge come from the same `priceCart` the diner's own cart
 * runs, and an exact tip is capped there rather than trusted from the request.
 */
export function priceTillCart(items: OrderLineItem[], promotions: PromotionWithItems[],
  restaurant: { service_pct: number; service_enabled: boolean }, tip: { tipPct?: unknown; tipAmount?: unknown }) {
  return priceCart({
    items,
    servicePct: restaurant.service_pct,
    serviceEnabled: restaurant.service_enabled,
    tipPct: Number(tip.tipPct) || 0,
    tipAmount: typeof tip.tipAmount === "number" ? tip.tipAmount : undefined,
    coupon: null,
    promos: toCartPromos(promotions),
  });
}
