import { createAdminClient } from "@/lib/supabase/admin";
import { parseReserveResult, stockDemand, toDemandPayload } from "@/lib/stock";
import type { OrderLineItem } from "@/lib/types";
import { dinerOrderRefusal } from "./diner-order-refusal";
import type { CardOpening } from "./card-session";
import type { CouponQuote } from "@/lib/coupon-service";
import type { PickupContact, PickupRefusal } from "./pickup";

interface CardOpeningStock {
  lines: OrderLineItem[];
  inventory: boolean;
  threshold: number;
  catalogRevision: string;
}

/**
 * The pending card order, its stock, its coupon redemption and the frozen
 * Stripe request, in one transaction (`create_pay_now_order_v1`). A pickup
 * goes through `create_pickup_order_v2`, which also checks the intake and the
 * unpaid-pickup caps again under the money lock and writes the pickup and who
 * collects it.
 */
export async function writeCardOpening(
  order: object, member: string | null, attempt: CardOpening,
  coupon: (CouponQuote & { amount: number }) | null, stock: CardOpeningStock,
  pickup: { contact: PickupContact; client: string; locale: string } | null = null,
) {
  const shared = {
    p_restaurant: attempt.restaurant_id, p_order: { ...order, id: attempt.id },
    p_attempt: attempt, p_coupon: coupon,
    p_demand: toDemandPayload(stockDemand(stock.lines)), p_inventory: stock.inventory,
    p_threshold: stock.threshold, p_revision: stock.catalogRevision,
  };
  const { data, error } = pickup
    ? await createAdminClient().rpc("create_pickup_order_v2", { ...shared, p_pickup: { ...pickup.contact, locale: pickup.locale },
      p_client: pickup.client })
    : await createAdminClient().rpc("create_pay_now_order_v1", { ...shared, p_member: member });
  const result = data as {
    orderId?: string; short?: unknown; couponUnavailable?: boolean; retry?: boolean; pickupRefused?: PickupRefusal;
  } | null;
  const reserved = parseReserveResult(data);
  return {
    error, id: result?.short ? undefined : result?.orderId,
    refusal: dinerOrderRefusal(result),
    short: result?.short ? reserved.short : undefined,
    low: reserved.low,
    couponUnavailable: result?.couponUnavailable === true, retry: result?.retry === true,
    pickupRefused: result?.pickupRefused ?? null,
  };
}

/** Whether this database response proves that the pending order did not commit. */
export function cardOpeningRolledBack(code: string | undefined): boolean {
  return /^(22|23|40|42|P0|PT|TT)/.test(code ?? "");
}
