import { createAdminClient } from "@/lib/supabase/admin";
import { dinerOrderRefusal } from "./diner-order-refusal";
import type { CardOpening } from "./card-session";
import type { CouponQuote } from "@/lib/coupon-service";

export async function writeCardOpening(
  order: object, member: string | null, attempt: CardOpening, coupon: (CouponQuote & { amount: number }) | null,
) {
  const { data, error } = await createAdminClient().rpc("create_pay_now_order_v1", {
    p_restaurant: attempt.restaurant_id, p_order: { ...order, id: attempt.id },
    p_member: member, p_attempt: attempt, p_coupon: coupon,
  });
  return { error, id: data?.orderId as string | undefined,
    refusal: dinerOrderRefusal(data), couponUnavailable: data?.couponUnavailable === true, retry: data?.retry === true };
}

/** Whether this database response proves that the pending order did not commit. */
export function cardOpeningRolledBack(code: string | undefined): boolean {
  return /^(22|23|40|42|P0|PT|TT)/.test(code ?? "");
}

