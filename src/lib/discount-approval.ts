import { couponBase, type DishesSource } from "@/lib/coupon-base";
import { couponProblem, toAppliedCoupon, type CouponProblem, type CouponRow } from "@/lib/coupon-service";
import { applyCoupon } from "@/lib/pricing";
import type { Order } from "@/lib/types";

export const DISCOUNT_ORDER_COLUMNS = "id, total, tip, service_fee, paid, written_off, status, coupon_code, currency, account_id";
export type DiscountOrder = Pick<Order, "id" | "total" | "tip" | "service_fee" | "paid" | "written_off" | "status" | "coupon_code" | "currency" | "account_id">;

type DiscountApprovalQuote =
  | { code: string; amount: number }
  | { problem: "invalidCoupon"; reason: CouponProblem }
  | { problem: "missingCoupon" | "billChanged" };

/** Preview the same coupon and price checks used before the locked approval. */
export function discountApprovalQuote(
  coupon: CouponRow | null, orders: DishesSource[], orderCount: number, requestedAmount: number,
): DiscountApprovalQuote {
  if (!coupon) return { problem: "missingCoupon" };
  const food = couponBase(orders);
  const reason = couponProblem(coupon, food);
  if (reason) return { problem: "invalidCoupon", reason };
  const amount = applyCoupon(toAppliedCoupon(coupon), food);
  if (amount !== requestedAmount || amount <= 0 || orders.length !== orderCount) return { problem: "billChanged" };
  return { code: coupon.code, amount };
}
