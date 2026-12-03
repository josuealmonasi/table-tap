import { combineResults, isolateJob, RECOVERY_REVIEW_THRESHOLD, reportRecoveryReview, runBatch, trackRecoveryFailures,
  type RecoveryContext } from "./job";
import { reconcileSavedRefund, type SavedRefund } from "./refund-item";
import { notifyOverdueDue } from "./overdue";

export async function recoverRefunds(context: RecoveryContext) {
  const { db } = context;
  const columns = "id, restaurant_id, amount, created_at, stripe_refund_id, stripe_account_id, stripe_payment_intent, recovery_failures";
  const orders = await isolateJob("order refunds", () => runBatch("order refunds", context, (limit, offset = 0) => db.from("refund_attempts")
    .select(`${columns}, operation_id, currency, refund_operations!inner(id, source, status, currency, stripe_account_id, stripe_payment_intent)`, { count: "exact" })
    .eq("origin", "app").eq("refund_operations.source", "stripe").in("refund_operations.status", ["pending", "processing"])
    .not("stripe_refund_id", "is", null).or("provider_status.is.null,provider_status.in.(pending,requires_action)")
    .isDistinct("recovery_failures", RECOVERY_REVIEW_THRESHOLD)
    .order("created_at").order("id").range(offset, offset + limit - 1).returns<SavedRefund[]>(), row => reconcileSavedRefund(context, row),
  "created_at", { trackFailures: trackRecoveryFailures(context, "refund_attempts") }));
  const dues = await isolateJob("duplicate refunds", () => runBatch("duplicate refunds", context, (limit, offset = 0) => db.from("refund_due_attempts")
    .select(`${columns}, due_id, refunds_due!inner(currency, refunded_at, stripe_account_id, stripe_payment_intent, amount, table_label, account_name)`, { count: "exact" })
    .is("refunds_due.refunded_at", null).not("stripe_refund_id", "is", null)
    .or("provider_status.is.null,provider_status.in.(pending,requires_action)")
    .isDistinct("recovery_failures", RECOVERY_REVIEW_THRESHOLD)
    .order("created_at").order("id").range(offset, offset + limit - 1).returns<SavedRefund[]>(), row => reconcileSavedRefund(context, row),
  "created_at", {
    onOverdue: row => notifyOverdueDue(context, row),
    trackFailures: trackRecoveryFailures(context, "refund_due_attempts"),
  }));
  return reportRecoveryReview(db, combineResults([orders, dues], "created_at"), ["refund_attempts", "refund_due_attempts"]);
}
