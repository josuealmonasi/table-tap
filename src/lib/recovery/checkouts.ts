import { abandonCheckout, settleCheckout } from "@/lib/checkout-settle";
import { stripeLiveMode } from "@/lib/diner-checkout";
import { completedNoCostOrder } from "@/lib/checkout-completion";
import { recoverCardOpenings } from "./card-openings";
import { combineResults, isolateJob, RECOVERY_REVIEW_THRESHOLD, reportRecoveryReview, runBatch, trackRecoveryFailures,
  type RecoveryContext, type ReviewableItem } from "./job";

interface OpenCheckout extends ReviewableItem {
  stripe_session_id: string;
  stripe_account_id: string;
  livemode: boolean;
}

/** The webhook's head start: a session younger than this is left to it. */
export const WEBHOOK_GRACE_MS = 2 * 60 * 1000;

/**
 * A diner checkout whose webhook never came.
 *
 * 2026-12-01: a diner paid MX$115.50 online, Stripe completed the session,
 * and production had received no Connect webhook at all — the order stayed
 * `pending_payment`, the receipt said "No encontrado" and the tracker kept
 * asking to be paid. Every open checkout older than the grace period is read
 * from Stripe, on its own connected account, and finished through the SAME
 * paths the webhook takes: `settleCheckout` and `abandonCheckout` verify the
 * frozen provenance, take or release the fee, and are safe to run twice, so a
 * webhook that does arrive — before, during or after — changes nothing.
 *
 * Still open on Stripe (the diner is on the page) or complete but unpaid (an
 * async method still deciding) is left for the next run.
 */
export async function recoverCheckouts(context: RecoveryContext) {
  const { db, client } = context;
  const cutoff = new Date(Date.now() - WEBHOOK_GRACE_MS).toISOString();
  // A checkout made under the other key's mode can never verify here.
  const livemode = stripeLiveMode();
  const openings = isolateJob("checkout openings", () => recoverCardOpenings(context, cutoff, livemode));
  const bound = isolateJob("bound checkouts", () => runBatch("checkouts", context, (limit, offset = 0) => db.from("diner_checkouts")
    .select("id, restaurant_id, created_at, stripe_session_id, stripe_account_id, livemode, recovery_failures", { count: "exact" })
    .eq("status", "open").eq("livemode", livemode).not("stripe_session_id", "is", null).lt("created_at", cutoff)
    .isDistinct("recovery_failures", RECOVERY_REVIEW_THRESHOLD)
    .order("created_at").order("id").range(offset, offset + limit - 1).returns<OpenCheckout[]>(), async row => {
    const session = await client.checkout.sessions.retrieve(row.stripe_session_id, {}, { stripeAccount: row.stripe_account_id });
    // Read from Stripe with our own key on the account it was saved under:
    // that is what the webhook's signature and `event.account` vouch for.
    const origin = { account: row.stripe_account_id, livemode: row.livemode };
    if (session.status === "complete" && (session.payment_status === "paid" || completedNoCostOrder(session))) {
      await settleCheckout(session, origin);
      return true;
    }
    if (session.status === "expired") {
      await abandonCheckout(session, origin);
      return true;
    }
    return false;
  }, "created_at", { trackFailures: trackRecoveryFailures(context, "diner_checkouts") }));
  const result = combineResults(await Promise.all([openings, bound]), "created_at");
  return reportRecoveryReview(db, result, ["diner_checkouts"]);
}
