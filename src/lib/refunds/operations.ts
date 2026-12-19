import { after } from "next/server";
import { syncReturnedFee } from "./fee";
import { recoverQueuedFees } from "./fee-queue";
import { refundProgress } from "./progress";
import type Stripe from "stripe";
import { stripe } from "@/lib/stripe";
import { createAdminClient } from "@/lib/supabase/admin";
import { SupportLimitRefusal } from "@/lib/support-queue";
import { everyRow, everyRowByCreation, everyRowIn } from "@/lib/paged";
import {
  checkReviewedReturn, discoverReturn, flagReturnForReview, recheckChargeRefunds,
  refundEvidence, refundForAttempt, retireUnsentReturn, returnCharge, verifiedRefund,
} from "./return-provider";

export interface RefundOperation {
  id: string;
  adjustment_id: string;
  source: "stripe" | "cash" | "terminal" | "review" | "saldo";
  amount: number;
  tip: number;
  currency: string;
  status: "pending" | "processing" | "succeeded" | "failed" | "review";
  original_collector: string | null;
  created_at: string;
  outstanding_cents?: number;
  /** Which order, table and kind of return it is: two MX$100 cash returns were
   *  otherwise the same row, and the wrong guest could be paid (B5). */
  order_id?: string | null;
  table_label?: string | null;
  kind?: "cancel" | "return" | null;
}

/** Fee recovery after the response, so an unavailable provider cannot hold up
 *  opening Bills. Never from the returns list Pedidos polls: a read every 15 s
 *  is no place for a write path that may call Stripe. The recover cron drains
 *  the fee queue every completion enqueues. */
export function recoverOrderRefundFeesLater(restaurantId: string): void {
  after(() => recoverOrderRefundFees(restaurantId, "fee recovery")
    .catch(error => console.error("Order refund fee recovery remains pending", error)));
}

/**
 * Progress rules stay in SQL. One batch replaces the per-operation calls that
 * a restaurant with 38 open returns sent into a small PostgREST pool every
 * 15 s, making every other request on the page queue behind them.
 */
export async function orderRefunds(restaurantId: string, adjustmentId?: string): Promise<RefundOperation[]> {
  const db = createAdminClient();
  const operations = () => db.from("refund_operations")
    .select("id, adjustment_id, source, amount, tip, currency, status, original_collector, created_at")
    .eq("restaurant_id", restaurantId);
  const rows = adjustmentId
    ? await everyRow<RefundOperation>((from, to) => operations().eq("adjustment_id", adjustmentId)
      .order("id").range(from, to), "the adjustment refunds")
    : await everyRowByCreation<RefundOperation>(() => operations().neq("status", "succeeded"), "the order refunds");
  const adjustments = await everyRowIn<{ id: string; order_id: string; kind: "cancel" | "return" }>(
    rows.map(r => r.adjustment_id), (ids, a, b) => db.from("order_adjustments").select("id, order_id, kind")
      .eq("restaurant_id", restaurantId).in("id", ids).order("id").range(a, b), "the returns' orders");
  const orders = await everyRowIn<{ id: string; table_label: string | null }>(
    adjustments.map(a => a.order_id), (ids, a, b) => db.from("orders").select("id, table_label")
      .eq("restaurant_id", restaurantId).in("id", ids).order("id").range(a, b), "the returns' tables");
  const progress = await refundProgress(db, restaurantId, rows.map(row => row.id));
  return rows.map(row => {
    const adjustment = adjustments.find(a => a.id === row.adjustment_id);
    const identity = { order_id: adjustment?.order_id ?? null, kind: adjustment?.kind ?? null,
      table_label: orders.find(o => o.id === adjustment?.order_id)?.table_label ?? null };
    return { ...row, ...identity, outstanding_cents: progress.get(row.id)! };
  });
}

/** Persist provider state before showing completion. A lost response reuses
 * the durable attempt's exact request, account and idempotency key. */
export async function executeOrderRefund(
  restaurantId: string, operationId: string, actor: string, client: Stripe = stripe,
  { allowReview = true, retried = false, supportUser, feeOnly = false }:
    { allowReview?: boolean; retried?: boolean; supportUser?: string;
      /** Fee recovery: never prepares or sends a customer refund (review845b finding 4). */
      feeOnly?: boolean } = {},
): Promise<boolean> {
  const db = createAdminClient();
  const operation = await returnCharge(restaurantId, operationId);
  if (!operation || operation.source !== "stripe") return false;
  if (operation.status === "review") {
    if (allowReview) await checkReviewedReturn(client, restaurantId, operation, actor);
    return false;
  }
  const { stripe_payment_intent: intent, stripe_account_id: account } = operation;
  // Completed money needs only fee recovery. Opening Bills must never POST it again.
  if (operation.status === "succeeded") {
    await syncReturnedFee(client, restaurantId, operation.stripe_payment_intent, operation.stripe_account_id)
      .catch(error => console.error("Order refund fee reconciliation remains pending", operationId, error));
    return true;
  }
  // Reopened since the fee worker listed it: the customer refund waits for a person.
  if (feeOnly) return false;
  let discovered: Awaited<ReturnType<typeof discoverReturn>>;
  try { discovered = await discoverReturn(client, restaurantId, operation, actor); }
  catch (error) { console.error("Order refund discovery remains pending", operationId, error); return false; }
  if (discovered.blocked) return false;
  // Support's attempt is capped by the database on the whole return (sweep-support 2, 4).
  const { data: attempt, error } = supportUser
    ? await db.rpc("start_refund_attempt_support_v1", { p_restaurant: restaurantId, p_operation: operationId, p_actor_user: supportUser })
    : await db.rpc("start_refund_attempt", { p_restaurant: restaurantId, p_operation: operationId });
  if (error) throw new Error(`Could not prepare the refund: ${error.message}`);
  if (attempt?.outcome === "over_limit") throw new SupportLimitRefusal();
  if (!attempt) return false;
  // A manager can finish with manual refunds before start takes its lock.
  // That completion has no app attempt; its charge still needs fee recovery.
  if (attempt.operation_status === "succeeded" || attempt.outstanding_cents === 0) {
    await reconcileFee();
    return true;
  }
  // Pre-deploy attempts have no currency. The operation keeps the charge's
  // currency even when the restaurant has since switched its menu.
  if (attempt.stripe_account_id !== operation.stripe_account_id || attempt.stripe_payment_intent !== operation.stripe_payment_intent
    || (attempt.currency ?? operation.currency) !== operation.currency) return false;
  async function reconcileFee() {
    try {
      await syncReturnedFee(client, restaurantId, intent, account);
    } catch (error) {
      // A fee lookup cannot undo money already returned to the diner. The
      // ledger keeps consuming the fee until a later verified reconciliation.
      console.error("Order refund fee reconciliation remains pending", operationId, error);
    }
  }
  const options = { stripeAccount: attempt.stripe_account_id as string };
  // Recover evidence before considering a new request, even after the key expires.
  const saved = { ...attempt, operation_id: operationId };
  const matchesAttempt = (made: Stripe.Refund) => refundForAttempt(made, saved);
  let prior = discovered.refunds.find(matchesAttempt);
  if (!attempt.stripe_refund_id && !prior) {
    // Keep the existing 23-hour cutoff, and retire an expired attempt only
    // after a full list shows no provider refund for it (sweep 6, finding 1).
    const age = attempt.created_at ? Date.now() - Date.parse(attempt.created_at) : NaN;
    if (!retried && !attempt.provider_status && age >= 24 * 3600000) {
      let retired: boolean;
      try { retired = await retireUnsentReturn(restaurantId, operationId, attempt.id, actor); }
      catch (error) {
        console.error("Order refund remains pending", operationId, error);
        return false;
      }
      return retired ? executeOrderRefund(restaurantId, operationId, actor, client, { allowReview, retried: true, supportUser }) : false;
    }
    if (!Number.isFinite(age) || age >= 23 * 3600000
      || !Number.isSafeInteger(attempt.outstanding_cents) || attempt.outstanding_cents <= 0
      || !attempt.idempotency_key || Math.round(Number(attempt.amount) * 100) !== attempt.outstanding_cents) return false;

    // A failed final read propagates before any request can go to Stripe.
    const latest = await recheckChargeRefunds(client, restaurantId, operation, discovered.refunds, saved);
    if (latest.foreign) {
      await flagReturnForReview(restaurantId, operationId, attempt.id, actor, latest.foreign.id);
      return false;
    }
    prior = latest.refunds.find(matchesAttempt);
  }
  let refund: Stripe.Refund;
  try {
    refund = attempt.stripe_refund_id ? await client.refunds.retrieve(attempt.stripe_refund_id, options)
      : prior ?? await client.refunds.create({
        payment_intent: attempt.stripe_payment_intent,
        amount: attempt.outstanding_cents,
        refund_application_fee: true,
        metadata: { refund_operation: operationId, refund_attempt: attempt.id },
      }, { ...options, idempotencyKey: attempt.idempotency_key });
  } catch (error) {
    // Unknown means outstanding, never completed and never a new attempt.
    console.error("Order refund remains pending", operationId, error);
    return false;
  }
  if (!verifiedRefund(refund, operation) || refund.amount !== Math.round(Number(attempt.amount) * 100)) return false;
  const { data: completed, error: writeError } = await db.rpc("finish_refund_operation_v2", {
    p_restaurant: restaurantId, p_operation: operationId, p_actor: actor,
    p_refunds: [refundEvidence(refund, operation)], p_attempt: attempt.id, p_status: refund.status,
  });
  if (writeError) throw new Error(`Could not record the refund outcome: ${writeError.message}`);
  const done = completed?.outcome === "completed" && refund.status === "succeeded";
  if (done) await reconcileFee();
  return done;
}

/** Recovery is separate from customer completion, including after a restart. */
export async function recoverOrderRefundFees(restaurantId: string, actor: string): Promise<void> {
  const db = createAdminClient();
  const pending = await everyRow<{ id: string }>((a, b) => db.from("refund_operations").select("id")
    .eq("restaurant_id", restaurantId).eq("source", "stripe").eq("status", "succeeded")
    .is("fee_reconciled_at", null).order("id").range(a, b), "the returned fees awaiting verification");
  await recoverQueuedFees(db, stripe, restaurantId);
  for (const operation of pending) await executeOrderRefund(restaurantId, operation.id, actor, stripe, { feeOnly: true, allowReview: false });
}
