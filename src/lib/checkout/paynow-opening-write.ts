import { createAdminClient } from "@/lib/supabase/admin";
import { parseReserveResult, stockDemand, toDemandPayload } from "@/lib/stock";
import type { OrderLineItem } from "@/lib/types";
import { dinerOrderRefusal } from "./diner-order-refusal";
import type { CardOpening } from "./card-session";
import type { CouponQuote } from "@/lib/coupon-service";

interface CardOpeningStock {
  lines: OrderLineItem[];
  inventory: boolean;
  threshold: number;
  catalogRevision: string;
}

/**
 * The pending card order, its stock, its coupon redemption and the frozen
 * Stripe request, in one transaction (`create_pay_now_order_v1`).
 */
export async function writeCardOpening(
  order: object, member: string | null, attempt: CardOpening,
  coupon: (CouponQuote & { amount: number }) | null, stock: CardOpeningStock,
) {
  const { data, error } = await createAdminClient().rpc("create_pay_now_order_v1", {
    p_restaurant: attempt.restaurant_id, p_order: { ...order, id: attempt.id },
    p_member: member, p_attempt: attempt, p_coupon: coupon,
    p_demand: toDemandPayload(stockDemand(stock.lines)), p_inventory: stock.inventory,
    p_threshold: stock.threshold, p_revision: stock.catalogRevision,
  });
  const result = data as { orderId?: string; short?: unknown; couponUnavailable?: boolean; retry?: boolean } | null;
  const reserved = parseReserveResult(data);
  return {
    error, id: result?.short ? undefined : result?.orderId,
    refusal: dinerOrderRefusal(result),
    short: result?.short ? reserved.short : undefined,
    low: reserved.low,
    couponUnavailable: result?.couponUnavailable === true, retry: result?.retry === true,
  };
}

/** Whether this database response proves that the pending order did not commit. */
export function cardOpeningRolledBack(code: string | undefined): boolean {
  return /^(22|23|40|42|P0|PT|TT)/.test(code ?? "");
}
