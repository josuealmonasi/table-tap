import { mailConfigured, sendMail, type MailResult } from "@/lib/mail";
import { hasTime, type RecoveryContext, type RecoveryResult } from "./job";
import { pickupReadyMail } from "./pickup-ready-mail";

/**
 * Order ahead's "your order is ready" email (schema.sql, "Order ahead
 * (pickup), PR 5 of 6"). The database queues one job per order when the
 * pickup becomes ready; this claims due jobs under a lease, sends each with
 * its own stable idempotency key, and finishes it. A send that may have
 * reached Resend is retried with the same key, which Resend deduplicates for
 * 24 hours; after that the claim marks it `uncertain` and the pickup desk
 * says so. Then it purges the contacts whose 30 days are up.
 */

export const PICKUP_READY_LEASE_SECONDS = 120;
const CLAIM_LIMIT = 25;
const SEND_TIMEOUT_MS = 8_000;

export interface ClaimedPickupNotice {
  job_id: string;
  restaurant_id: string;
  order_id: string;
  lease_token: string;
  attempt: number;
  idempotency_key: string;
  email: string;
  locale: string | null;
  restaurant_name: string | null;
  handoff_ref: string;
}

export type SendOutcome = "sent" | "retry" | "unknown" | "failed";

/** What a send's answer means for the job. A throw is a reply we never saw. */
export function sendOutcome(result: MailResult): SendOutcome {
  if (result.sent) return "sent";
  if (result.reason === "unconfigured") return "retry";
  return result.retryable ? "retry" : "failed";
}

/** 1, 2, 4, 8, 16 minutes: six attempts end well inside Resend's window. */
export function retryDelaySeconds(attempt: number): number {
  return Math.min(3600, 60 * 2 ** Math.max(0, attempt - 1));
}

function trackerLink(orderId: string): string {
  return `${(process.env.NEXT_PUBLIC_SITE_URL ?? "https://tabletap.shop").replace(/\/$/, "")}/order/${orderId}`;
}

async function sendNotice(context: RecoveryContext, job: ClaimedPickupNotice): Promise<{ outcome: SendOutcome; error: string | null }> {
  const restaurant = job.restaurant_name?.trim() || "TableTap";
  const mail = pickupReadyMail({ ref: job.handoff_ref, restaurant, link: trackerLink(job.order_id), locale: job.locale });
  const remaining = Math.max(1, Math.min(SEND_TIMEOUT_MS, context.deadline - Date.now()));
  try {
    const result = await sendMail({ ...mail, to: job.email, fromName: restaurant, idempotencyKey: job.idempotency_key,
      signal: AbortSignal.timeout(remaining), throwOnUncertainDelivery: true });
    const outcome = sendOutcome(result);
    const error = result.sent ? null : [result.reason, result.status, result.code].filter(Boolean).join(" ");
    return { outcome, error };
  } catch (error) {
    // Never the provider's text: it may quote the address.
    return { outcome: "unknown", error: error instanceof Error && error.name === "TimeoutError" ? "timeout" : "uncertain" };
  }
}

export async function recoverPickupReady(context: RecoveryContext): Promise<RecoveryResult> {
  const { db } = context;
  const result: RecoveryResult = { done: 0, pending: null, failed: 0, oldest_pending_at: null,
    oldest_pending_age_seconds: null, age_basis: "next_attempt_at" };
  // Without a mail provider nothing is claimed, so no attempt is spent.
  if (mailConfigured()) {
    const { data, error } = await db.rpc("claim_pickup_ready_jobs_v1",
      { p_limit: CLAIM_LIMIT, p_lease_seconds: PICKUP_READY_LEASE_SECONDS });
    if (error) throw new Error(`pickup ready claim: ${error.message}`);
    for (const job of (data ?? []) as ClaimedPickupNotice[]) {
      // Out of time: the lease runs out and the next run reclaims it.
      if (!hasTime(context)) break;
      const { outcome, error: sendError } = await sendNotice(context, job);
      const { data: finished, error: finishError } = await db.rpc("finish_pickup_ready_job_v1", {
        p_job: job.job_id, p_lease: job.lease_token, p_outcome: outcome,
        p_retry_seconds: retryDelaySeconds(job.attempt), p_error: sendError,
      });
      if (finishError || finished !== "ok") {
        result.failed++;
        console.error("Pickup ready notice not finished", job.restaurant_id, finishError?.message ?? finished);
      } else if (outcome === "sent") result.done++;
      else if (outcome !== "retry") result.failed++;
    }
  }
  const { error: purgeError } = await db.rpc("purge_pickup_contacts_v1");
  if (purgeError) { result.failed++; console.error("Pickup contact purge failed", purgeError.message); }
  // The waitlist's names, on the same schedule: twelve hours and gone.
  const { error: waitlistError } = await db.rpc("purge_waitlist_v1");
  if (waitlistError) { result.failed++; console.error("Waitlist purge failed", waitlistError.message); }

  const { data: oldest, count, error: countError } = await db.from("pickup_ready_jobs")
    .select("next_attempt_at", { count: "exact" }).in("status", ["pending", "sending"])
    .order("next_attempt_at").limit(1);
  if (countError || count === null) return { ...result, failed: result.failed + 1, observation_failed: true };
  const at = (oldest?.[0]?.next_attempt_at as string | undefined) ?? null;
  return { ...result, pending: count, oldest_pending_at: at,
    oldest_pending_age_seconds: at ? Math.max(0, Math.floor((Date.now() - Date.parse(at)) / 1000)) : null };
}
