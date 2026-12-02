import type { NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { createAdminClient } from "@/lib/supabase/admin";
import { parseReserveResult, stockDemand, toDemandPayload, type StockWarning, type StockShortfall } from "@/lib/stock";
import type { OrderLineItem } from "@/lib/types";

/** Why the database would not save a diner's table order. */
export type DinerOrderRefusal = "sittingClosed" | "notMember" | "payLaterNeedsStaff" | "sittingPayLaterFull";

const REFUSALS: DinerOrderRefusal[] = ["sittingClosed", "notMember", "payLaterNeedsStaff", "sittingPayLaterFull"];

export interface DinerOrderInsert {
  id: string | null;
  refusal: DinerOrderRefusal | null;
  error: { code?: string; message: string } | null;
  short?: StockShortfall[];
  low?: StockWarning[];
}

/** The refusal named in a writer's answer, if any. */
export function dinerOrderRefusal(result: object | null | undefined): DinerOrderRefusal | null {
  if (!result) return null;
  return REFUSALS.find(key => (result as Record<string, unknown>)[key] === true) ?? null;
}

/**
 * A pending card order. Its stock moves in the same transaction, and a table
 * order is saved only while its sitting is open.
 */
export async function insertDinerCardOrder(
  restaurantId: string, input: {
    order: object; lines: OrderLineItem[];
    inventory: boolean; threshold: number; catalogRevision: string;
  },
): Promise<DinerOrderInsert> {
  const { data, error } = await createAdminClient().rpc("create_diner_card_order_v1", {
    p_restaurant: restaurantId, p_order: input.order,
    p_demand: toDemandPayload(stockDemand(input.lines)), p_inventory: input.inventory,
    p_threshold: input.threshold, p_revision: input.catalogRevision,
  });
  if (error) return { id: null, refusal: null, error };
  const result = data as { orderId?: string; short?: unknown } | null;
  const refusal = dinerOrderRefusal(result);
  if (refusal) return { id: null, refusal, error: null };
  const stock = parseReserveResult(data);
  return { id: result?.orderId ?? null, refusal: null, error: null,
    short: result?.short ? stock.short : undefined, low: stock.low };
}

/** The diner's answer for each refusal, in their language. */
export async function refuseDinerOrder(refusal: DinerOrderRefusal): Promise<NextResponse> {
  switch (refusal) {
    case "sittingClosed": return await apiError("apiErr.tableBillClosedScan", 409);
    case "notMember": return await apiError("apiErr.tableJoin", 403);
    case "payLaterNeedsStaff": return await apiError("apiErr.payLaterNeedsStaff", 409);
    case "sittingPayLaterFull": return await apiError("apiErr.tablePayLaterFull", 409);
  }
}
