import { CardSessionRefused, openCardSession, type CardOpening } from "@/lib/checkout/card-session";
import { retirePayNowAttempt } from "@/lib/checkout/paynow-attempt";
import { hasTime, RECOVERY_REVIEW_THRESHOLD, runBatch, trackRecoveryFailures,
  type RecoveryContext, type ReviewableItem } from "./job";

type UnboundOpening = CardOpening & ReviewableItem;
const KEY_WINDOW_MS = 23 * 60 * 60 * 1000;
const MIN_PAGE_LIFETIME_MS = 30 * 60 * 1000;

/**
 * Only a full listing on the frozen account can rule out a payable or completed page.
 * The saved expiry bounds when Stripe can create a new page for this request.
 */
async function noPayablePageExists(context: RecoveryContext, row: UnboundOpening): Promise<boolean> {
  const expires = row.stripe_params.session.expires_at;
  const created = Math.floor(Date.parse(row.created_at) / 1000);
  if (!Number.isFinite(created) || !Number.isSafeInteger(expires) || Date.now() < expires * 1000) return false;
  const pages = context.client.checkout.sessions.list({
    created: { gte: created - 60, lte: expires }, limit: 100,
  }, { stripeAccount: row.stripe_account_id });
  for await (const page of pages) {
    if (!hasTime(context)) return false;
    if (page.metadata?.order_id === row.id && (page.status !== "expired" || page.payment_status !== "unpaid")) {
      return false;
    }
  }
  return true;
}

export function recoverCardOpenings(context: RecoveryContext, cutoff: string, livemode: boolean) {
  return runBatch("checkout openings", context, (limit, offset = 0) => context.db.from("diner_checkouts")
    .select("*", { count: "exact" }).eq("status", "open").eq("livemode", livemode)
    .is("stripe_session_id", null).not("stripe_params->session", "is", null).lt("created_at", cutoff)
    .isDistinct("recovery_failures", RECOVERY_REVIEW_THRESHOLD)
    .order("created_at").order("id").range(offset, offset + limit - 1).returns<UnboundOpening[]>(), async row => {
    const age = Date.now() - Date.parse(row.created_at);
    if (age >= 0 && age < KEY_WINDOW_MS) {
      try {
        await openCardSession(context.client, row);
        // The normal checkout scan now owns its settlement and expiry.
        return false;
      } catch (error) {
        // Stripe refuses a page that expires in under 30 minutes, so a replay
        // late in the window fails while the original page may still be
        // payable. Wait for the frozen expiry instead of reporting a failure.
        const expiresMs = row.stripe_params.session.expires_at * 1000;
        if (Date.now() < expiresMs && expiresMs - Date.now() < MIN_PAGE_LIFETIME_MS) return false;
        if (!await noPayablePageExists(context, row)) throw error instanceof CardSessionRefused ? error.cause : error;
      }
    } else if (!await noPayablePageExists(context, row)) return false;
    await retirePayNowAttempt(row.id, row.id, null);
    return true;
  }, "created_at", { trackFailures: trackRecoveryFailures(context, "diner_checkouts") });
}
