import { round2 } from "@/lib/money";
import { couponDecimal, couponUnitsAt } from "@/lib/coupon-decimal";

/** The stored figures of an order that say what its dishes came to. */
export interface DishesSource {
  total: number | string;
  tip?: number | string | null;
  service_fee?: number | string | null;
}

/**
 * What a coupon is judged and spread on: the dishes, never the service charge
 * or a gratuity.
 *
 * The cart prices a coupon on the dishes before service is added, so every
 * later place a coupon meets a bill has to use the same base: the diner paying
 * at the table (`bill/pay`, the bill screen) and the floor applying one from
 * the till (`bill/discount`, its approval and its list of options). They once
 * disagreed — staff judged MX$90 of food plus MX$15 of service as MX$105 and
 * passed a MX$100 minimum the diner's own screen refused (2026-11-26). The SQL
 * writers (`apply_bill_discount_v3`, `approve_discount_request_v4`) spell the
 * same rule as `greatest(total - tip - service_fee, 0)`.
 */
export function dishesOf(order: DishesSource): number {
  return round2(rawDishes(order));
}

/**
 * Add the dishes at their stored precision, as SQL's `sum(greatest(...))`
 * does. The final discount is rounded after multiplication.
 */
export function couponBase(orders: DishesSource[]): number {
  const amounts = orders.map(o => [o.total, o.tip ?? 0, o.service_fee ?? 0]);
  if (amounts.some(values => values.some(value => !Number.isFinite(Number(value))))) return NaN;
  const decimals = amounts.map(values => values.map(value => couponDecimal(value)));
  const scale = decimals.reduce((max, row) => row.reduce((s, value) => Math.max(s, value.scale), max), 0);
  const total = decimals.reduce((sum, [gross, tip, fee]) => {
    const dishes = couponUnitsAt(gross, scale) - couponUnitsAt(tip, scale) - couponUnitsAt(fee, scale);
    return dishes > BigInt(0) ? sum + dishes : sum;
  }, BigInt(0));
  return Number(`${total}e-${scale}`);
}

function rawDishes(order: DishesSource): number {
  return Math.max(0, Number(order.total) - Number(order.tip ?? 0) - Number(order.service_fee ?? 0));
}
