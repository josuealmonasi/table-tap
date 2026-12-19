import { stripeLiveMode } from "@/lib/diner-checkout";
import { bindOnlineLoad, expireOnlineLoad } from "@/lib/saldo/loads";
import { requestOnlineLoadSession } from "@/lib/saldo/online-load";
import { readChargeRefunds } from "@/lib/saldo/charge-refunds";
import { sendRefundAttempt } from "@/lib/saldo/refund-attempt";
import { sendSaldoRefund } from "@/lib/saldo/refund-obligation";
import { expireSaldoSession, settleSaldoSession } from "@/lib/saldo/settle-load";
import { stripeRefusedOutright } from "@/lib/platform-fee";
import type Stripe from "stripe";
import { combineResults, countRecoveryReview, isolateJob, RECOVERY_REVIEW_THRESHOLD, reportRecoveryReview, runBatch, trackRecoveryFailures,
  type RecoveryContext, type ReviewableItem } from "./job";

/** The webhook's head start: an attempt younger than this is left to it. */
const SALDO_GRACE_MS = 2 * 60 * 1000;

const SALDO_REVIEW = ["saldo_fundings", "saldo_refund_obligations", "saldo_refunds", "saldo_refund_attempts",
  "saldo_charge_reads", "saldo_clawbacks"] as const;

interface PendingFunding extends ReviewableItem {
  source_ref: string | null;
  stripe_account_id: string;
  livemode: boolean;
  stripe_params: Stripe.Checkout.SessionCreateParams;
}

/**
 * Online saldo loads whose webhook never came, and captures owed back.
 *
 * A pending attempt is read from Stripe on its own connected account and
 * finished through the webhook's own paths, which are safe to run twice. An
 * attempt whose session was never bound replays its frozen request under the
 * same idempotency key: Stripe answers the session it already made (or makes
 * the first one), so a page the diner may have paid is never lost.
 */
export async function recoverSaldoLoads(context: RecoveryContext) {
  const { db, client } = context;
  const cutoff = new Date(Date.now() - SALDO_GRACE_MS).toISOString();
  const livemode = stripeLiveMode();
  const fundings = isolateJob("saldo fundings", () => runBatch("saldo fundings", context, (limit, offset = 0) => db
    .from("saldo_fundings")
    .select("id, restaurant_id, created_at, source_ref, stripe_account_id, livemode, stripe_params, recovery_failures", { count: "exact" })
    .eq("rail", "stripe_checkout").eq("status", "pending").eq("livemode", livemode).lt("created_at", cutoff)
    .isDistinct("recovery_failures", RECOVERY_REVIEW_THRESHOLD)
    .order("created_at").order("id").range(offset, offset + limit - 1).returns<PendingFunding[]>(), async row => {
    const origin = { account: row.stripe_account_id, livemode: row.livemode };
    let sessionId = row.source_ref;
    if (!sessionId) {
      let session: Stripe.Checkout.Session;
      try {
        session = await requestOnlineLoadSession(client, row.id, row.stripe_account_id, row.stripe_params);
      } catch (error) {
        if (!stripeRefusedOutright(error)) throw error;
        const expired = await expireOnlineLoad(db, row.restaurant_id, row.id,
          { sessionId: null, stripeAccount: row.stripe_account_id, livemode: row.livemode }, "checkout refused");
        if (!expired.ok) throw new Error(`saldo attempt: ${expired.refusal ?? expired.error}`);
        return true;
      }
      const bound = await bindOnlineLoad(db, row.restaurant_id, row.id, session.id);
      if (!bound.ok) throw new Error(`saldo attempt bind: ${bound.refusal ?? bound.error}`);
      sessionId = session.id;
    }
    const session = await client.checkout.sessions.retrieve(sessionId, {}, { stripeAccount: row.stripe_account_id });
    if (session.status === "complete" && session.payment_status === "paid") {
      await settleSaldoSession(session, origin, client, db);
      return true;
    }
    if (session.status === "expired") {
      await expireSaldoSession(session, origin, db);
      return true;
    }
    return false;
  }, "created_at", { trackFailures: trackRecoveryFailures(context, "saldo_fundings") }));
  const refunds = isolateJob("saldo refunds", () => runBatch("saldo refunds", context, (limit, offset = 0) => db
    .from("saldo_refund_obligations")
    .select("id, restaurant_id, created_at, recovery_failures", { count: "exact" })
    .eq("status", "due").eq("livemode", livemode).isDistinct("recovery_failures", RECOVERY_REVIEW_THRESHOLD)
    .order("created_at").order("id").range(offset, offset + limit - 1).returns<ReviewableItem[]>(),
  row => sendSaldoRefund(db, client, row.restaurant_id, row.id),
  "created_at", { trackFailures: trackRecoveryFailures(context, "saldo_refund_obligations") }));
  // Refunds of a top-up, and retries of a failed refund (PR 5b).
  const attempts = isolateJob("saldo refund attempts", () => runBatch("saldo refund attempts", context, (limit, offset = 0) => db
    .from("saldo_refund_attempts")
    .select("id, restaurant_id, created_at, recovery_failures", { count: "exact" })
    .eq("status", "pending").eq("livemode", livemode).isDistinct("recovery_failures", RECOVERY_REVIEW_THRESHOLD)
    .order("created_at").order("id").range(offset, offset + limit - 1).returns<ReviewableItem[]>(),
  row => sendRefundAttempt(db, client, row.restaurant_id, row.id),
  "created_at", { trackFailures: trackRecoveryFailures(context, "saldo_refund_attempts") }));
  // Top-ups refunded by hand in Stripe's dashboard, still to be read (PR 5c).
  const charges = isolateJob("saldo charges", () => runBatch("saldo charges", context, (limit, offset = 0) => db
    .from("saldo_charge_reads")
    .select("id, restaurant_id, created_at, recovery_failures", { count: "exact" })
    .eq("livemode", livemode).isDistinct("recovery_failures", RECOVERY_REVIEW_THRESHOLD)
    .order("created_at").order("id").range(offset, offset + limit - 1).returns<ReviewableItem[]>(),
  row => readChargeRefunds(db, client, row.restaurant_id, row.id),
  "created_at", { trackFailures: trackRecoveryFailures(context, "saldo_charge_reads") }));
  const result = combineResults(await Promise.all([fundings, refunds, attempts, charges]), "created_at");
  return reportRecoveryReview(db, result, SALDO_REVIEW);
}

/** Whether the idle probe must run the full recovery: saldo work it does not know about. */
export async function saldoRecoveryDue(db: RecoveryContext["db"], signal: AbortSignal): Promise<boolean> {
  const cutoff = new Date(Date.now() - SALDO_GRACE_MS).toISOString();
  const [open, owed, sent, charges] = await Promise.all([
    db.from("saldo_fundings").select("id", { count: "exact", head: true })
      .eq("rail", "stripe_checkout").eq("status", "pending").lt("created_at", cutoff)
      .isDistinct("recovery_failures", RECOVERY_REVIEW_THRESHOLD).abortSignal(signal),
    db.from("saldo_refund_obligations").select("id", { count: "exact", head: true })
      .eq("status", "due").isDistinct("recovery_failures", RECOVERY_REVIEW_THRESHOLD).abortSignal(signal),
    db.from("saldo_refund_attempts").select("id", { count: "exact", head: true })
      .eq("status", "pending").isDistinct("recovery_failures", RECOVERY_REVIEW_THRESHOLD).abortSignal(signal),
    db.from("saldo_charge_reads").select("id", { count: "exact", head: true })
      .isDistinct("recovery_failures", RECOVERY_REVIEW_THRESHOLD).abortSignal(signal),
  ]);
  const queues = [open, owed, sent, charges];
  return queues.some(queue => queue.error || queue.count === null || queue.count > 0);
}

/** Saldo rows waiting for a person, for a run that had no other saldo work. */
export function saldoReviewCount(db: RecoveryContext["db"], signal: AbortSignal): Promise<number> {
  return countRecoveryReview(db, SALDO_REVIEW, signal);
}
