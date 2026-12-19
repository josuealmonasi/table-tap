import { COUPON_COLUMNS, couponInPlan, type CouponRow } from "@/lib/coupon-service";
import { isValidCouponFormat, normalizeCoupon } from "@/lib/coupons";
import { DISCOUNT_ORDER_COLUMNS, discountApprovalQuote, type DiscountOrder } from "@/lib/discount-approval";
import { everyRowIn } from "@/lib/paged";
import { getPlan } from "@/lib/plan-server";
import { discountableOrders } from "@/lib/staff-discount";
import { createAdminClient } from "@/lib/supabase/admin";
import { mixesCurrencies } from "@/lib/discount-bill";

interface DiscountRequest {
  id: string;
  order_ids: string[];
  code: string;
  amount: number;
}

/** Read-only approval preflight. The approval writer rechecks under lock. */
export async function readDiscountBlockers(restaurantId: string, requests: DiscountRequest[]): Promise<Map<string, string | null>> {
  if (!requests.length) return new Map();
  const db = createAdminClient();
  const codes = requests.map(request => normalizeCoupon(request.code)).filter(isValidCouponFormat);
  const [orders, coupons, plan] = await Promise.all([
    everyRowIn<DiscountOrder>(requests.flatMap(request => request.order_ids), (ids, a, b) => db.from("orders")
      .select(DISCOUNT_ORDER_COLUMNS).eq("restaurant_id", restaurantId)
      .in("id", ids).order("id").range(a, b), "the discount orders"),
    everyRowIn<CouponRow>(codes, (slice, a, b) => db.from("coupons").select(COUPON_COLUMNS)
      .eq("restaurant_id", restaurantId).or(slice.map(code => `code.ilike.${code}`).join(","))
      .order("id").range(a, b), "the discount coupons"),
    getPlan(restaurantId),
  ]);
  const byOrder = new Map(orders.map(order => [order.id, order]));
  const byCode = new Map(coupons.filter(coupon => couponInPlan(plan?.limits, coupon))
    .map(coupon => [coupon.code.toUpperCase(), coupon]));
  return new Map(requests.map(request => {
    const requested = [...new Set(request.order_ids)].flatMap(id => byOrder.get(id) ?? []);
    // A request saved before bills were held to one currency: Reject stays (reviewbills).
    if (mixesCurrencies(requested)) return [request.id, "apiErr.discountTwoCurrencies"];
    const eligible = discountableOrders(requested);
    if (eligible.length === 0) return [request.id, "apiErr.nothingToDiscount"];
    const coupon = byCode.get(normalizeCoupon(request.code)) ?? null;
    const quote = discountApprovalQuote(coupon, eligible, request.order_ids.length, Number(request.amount));
    if (!("problem" in quote)) return [request.id, null];
    if (quote.problem === "missingCoupon") return [request.id, "apiErr.couponNotFound"];
    if (quote.problem === "invalidCoupon") return [request.id, `coupon.${quote.reason}`];
    return [request.id, "apiErr.approvalChanged"];
  }));
}
