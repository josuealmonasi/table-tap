import { checkoutPageRpc } from "@/lib/checkout-page-rpc";
import type { Actor } from "@/lib/api-guard";
import { round2 } from "@/lib/money";

export interface ReviewedCollection {
  tableId: string; expected: number; currency: string; skipTicketEmail?: boolean;
  /** Every order the screen showed: a bill grown by orders nobody reviewed is refused (sweep-bills 1). */
  /** null: a request from before the list was sent; it may only replay a saved receipt. */
  orderIds: string[] | null;
}

/**
 * The reviewed balance and the receipt are checked in the same money transaction.
 * The food is sent to the cent: 135.80 - 12.35 is 123.45000000000002 in
 * JavaScript, and the collector refuses anything but two decimals.
 */
export async function recordReviewed(actor: Actor, review: ReviewedCollection, amount: number, tip: number, method: string, ref: string) {
  const { data, error } = await checkoutPageRpc("collect_table_reviewed_v2", {
    p_restaurant: actor.restaurantId, p_table: review.tableId, p_expected: review.expected,
    p_currency: review.currency, p_amount: round2(amount - tip), p_tip: tip, p_method: method, p_actor: actor.email, p_ref: ref, p_skip_ticket_email: review.skipTicketEmail === true,
    p_order_ids: review.orderIds,
  });
  if (error) throw new Error(`Could not record the reviewed collection: ${error.message}`);
  const r = data as { outcome: string; amount: number; tip: number; owed: number; currency: string };
  return { wrote: r.outcome === "written", refused: r.outcome === "duplicate", covered: false,
    split: r.outcome === "split", changed: r.outcome === "changed", paying: r.outcome === "paying", landed: Number(r.amount ?? 0), tip: Number(r.tip ?? 0), owed: Number(r.owed), currency: r.currency };
}

