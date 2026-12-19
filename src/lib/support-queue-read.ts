// SERVER-ONLY. Reads the three kinds of request Support decides, for its queue.
import { createAdminClient } from "@/lib/supabase/admin";
import { everyRowByCreation } from "@/lib/paged";
import { refundsDue } from "@/lib/refunds/due-list";
import { orderRefunds } from "@/lib/refunds/operations";
import { supportQueue, type SupportItem } from "@/lib/support-queue";
import { readDiscountBlockers } from "@/lib/support-discount-blockers";

interface DiscountRow {
  id: string; created_at: string; amount: number; table_label: string | null; code: string; requested_by: string;
  order_ids: string[];
}

export async function readSupportQueue(restaurantId: string, currency: string): Promise<{ items: SupportItem[]; limit: number }> {
  const db = createAdminClient();
  const [discounts, dues, refunds, restaurant] = await Promise.all([
    everyRowByCreation<DiscountRow>(() => db.from("discount_requests")
      .select("id, created_at, amount, table_label, code, requested_by, order_ids")
      .eq("restaurant_id", restaurantId).eq("status", "pending"), "the discount requests"),
    refundsDue(restaurantId),
    orderRefunds(restaurantId),
    db.from("restaurants").select("support_limit").eq("id", restaurantId).single(),
  ]);
  if (restaurant.error) throw new Error("Could not read the Support limit");
  const approvalBlockers = await readDiscountBlockers(restaurantId, discounts);
  const items: SupportItem[] = [
    ...discounts.map(d => ({ kind: "discount" as const, id: d.id, createdAt: d.created_at, amount: Number(d.amount),
      currency, tableLabel: d.table_label, code: d.code, requestedBy: d.requested_by, approvalBlocker: approvalBlockers.get(d.id) ?? null })),
    ...dues.map(d => ({ kind: "refundDue" as const, id: d.id, createdAt: d.created_at, amount: Number(d.amount),
      currency: d.currency, tableLabel: d.table_label, accountName: d.account_name, feeOnly: Boolean(d.refunded_at) })),
    ...refunds.map(r => ({ kind: "orderRefund" as const, id: r.id, createdAt: r.created_at,
      amount: Number(r.amount), outstandingAmount: r.outstanding_cents === undefined ? Number(r.amount) : r.outstanding_cents / 100,
      currency: r.currency, tableLabel: r.table_label ?? null, orderId: r.order_id ?? null, source: r.source, status: r.status })),
  ];
  return { items: supportQueue(items), limit: Number(restaurant.data.support_limit ?? 0) };
}
