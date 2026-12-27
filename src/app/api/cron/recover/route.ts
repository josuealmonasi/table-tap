import { NextResponse } from "next/server";
import { drainTicketEmailQueue, type TicketDrain } from "@/lib/ticket-email";
import { cronAuthorized } from "@/lib/cron-auth";
import { githubCronAuthorized } from "@/lib/github-cron-auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { recoveryContext } from "@/lib/recovery/context";
import { isolateJob, type RecoveryJob, type RecoveryResult } from "@/lib/recovery/job";
import { recoverStock } from "@/lib/recovery/stock";
import { recoverFees } from "@/lib/recovery/fees";
import { recoverRefunds } from "@/lib/recovery/refunds";
import { recoverSubscriptions } from "@/lib/recovery/subscriptions";
import { recoverDisputes } from "@/lib/recovery/disputes";
import { recoverPriceNotices } from "@/lib/recovery/price-notices";
import { recoverPriceMoves, recoverPriceCatalogue } from "@/lib/recovery/price-moves";
import { recoverPriceRecipients } from "@/lib/recovery/price-recipients";
import { recoverTrialReminders } from "@/lib/recovery/trial-reminders";
import { recoverDailyDigests } from "@/lib/recovery/daily-digest";
import { recoverWeeklyReports, WEEKLY_AGE_BASIS } from "@/lib/recovery/weekly-report";
import { recoverStockEmails } from "@/lib/recovery/stock-email";
import { stockEmailWork } from "@/lib/recovery/stock-email-work";
import { STOCK_EMAIL_AGE_BASIS } from "@/lib/stock-email/schedule";
import { signedRecoveryAuthorized } from "@/lib/recovery/signed-auth";
import { schedulerHealth } from "@/lib/recovery/health.mjs";
import { purgeAccounting } from "@/lib/recovery/accounting-purge";
import { recoverCheckouts } from "@/lib/recovery/checkouts";
import { recoverSaldoLoads, saldoRecoveryDue, saldoReviewCount } from "@/lib/recovery/saldo-loads";
import { recoverPickupReady } from "@/lib/recovery/pickup-ready";
import { stripeLiveMode } from "@/lib/diner-checkout";
import { mailConfigured } from "@/lib/mail";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
/** The ticket drain's own budget, run alongside the jobs (which take at most
 * 5 × 10 s): it once ran in `after()` and got only what the jobs left of 60 s. */
const TICKET_DRAIN_MS = 40_000;
const noStore = { headers: { "Cache-Control": "no-store" } };
/** The accounting purge is one database call per run, usually ~15 ms. The
 * database sometimes stalls for over a second, and the default 1.5 s cap failed
 * this job 20 times (Nov 18 to Dec 10). Five seconds still fits its 10 s budget. */
const ACCOUNTING_REQUEST_MS = 5_000;

async function databaseSchedulerHealth(db: ReturnType<typeof createAdminClient>) {
  try {
    const { data, error } = await db.from("recovery_runs").select("at").eq("source", "database").eq("ok", true)
      .order("at", { ascending: false }).limit(1).maybeSingle();
    return schedulerHealth(true, data?.at ?? null, Boolean(error));
  } catch {
    return schedulerHealth(true, null, true);
  }
}

/** The drain's counts, plus tickets the claim expired during this run: a
 * ticket a day old is finished as `expired` inside `claim_ticket_emails`. */
async function drainTickets(): Promise<TicketDrain & { expired: number }> {
  const started = new Date().toISOString();
  const drain = await drainTicketEmailQueue(20, 50, Date.now() + TICKET_DRAIN_MS);
  const { count, error } = await createAdminClient().from("ticket_email_outbox")
    .select("id", { count: "exact", head: true }).eq("outcome", "expired").gte("finished_at", started);
  if (error) return { ...drain, expired: 0, errors: drain.errors + 1 };
  return { ...drain, expired: count ?? 0 };
}

async function runJobs() {
  // Ticket emails left waiting since the last payment request drained them:
  // claimed until the queue is empty or the budget runs out (Codex review of
  // #622). Never throws; it stops between groups and releases what it claimed.
  const tickets = drainTickets().catch(() => null);
  // More sequential budgets would exceed the route limit.
  // Recipients first (anyone Stripe bills on the tier), then their notices.
  const priceRecipients = isolateJob("price_recipients", () => recoverPriceRecipients(recoveryContext()));
  const priceNotices = priceRecipients.then(() => isolateJob("price_notices", () => recoverPriceNotices(recoveryContext())));
  // Moves run after notices are sent (they only touch notified subscribers),
  // and the catalogue change once its effective date has arrived.
  const priceMoves = priceNotices.then(() => isolateJob("price_moves", () => recoverPriceMoves(recoveryContext())));
  const priceCatalogue = isolateJob("price_catalogue", () => recoverPriceCatalogue(recoveryContext()));
  const accounting = isolateJob("accounting", () => purgeAccounting(recoveryContext(ACCOUNTING_REQUEST_MS)));
  // Diner payments whose webhook never came: alongside, not after — another
  // sequential budget would pass the route's 60 s.
  const checkouts = isolateJob("checkouts", () => recoverCheckouts(recoveryContext()));
  // Saldo top-ups whose webhook never came, and captures owed back: alongside too.
  const saldoLoads = isolateJob("saldo_loads", () => recoverSaldoLoads(recoveryContext()));
  const digest = isolateJob("daily_digest", () => recoverDailyDigests(recoveryContext()));
  const weekly = isolateJob("weekly_report", () => recoverWeeklyReports(recoveryContext()));
  const stockEmail = isolateJob("stock_email", () => recoverStockEmails(recoveryContext()));
  // A customer is waiting at the counter for this one: alongside, not after.
  const pickupReady = isolateJob("pickup_ready", () => recoverPickupReady(recoveryContext()));
  const jobs: Record<string, RecoveryJob> = { stock: recoverStock, refunds: recoverRefunds, fees: recoverFees, subscriptions: recoverSubscriptions, disputes: recoverDisputes,
    trial_reminders: recoverTrialReminders };
  const results: Record<string, RecoveryResult> = {};
  for (const [name, job] of Object.entries(jobs)) {
    // Each job gets its own deadline even when the previous provider failed.
    results[name] = await isolateJob(name, () => job(recoveryContext()));
    console.info("Scheduled recovery", { job: name, ...results[name] });
  }
  results.price_recipients = await priceRecipients;
  console.info("Scheduled recovery", { job: "price_recipients", ...results.price_recipients });
  results.price_notices = await priceNotices;
  console.info("Scheduled recovery", { job: "price_notices", ...results.price_notices });
  results.price_moves = await priceMoves;
  console.info("Scheduled recovery", { job: "price_moves", ...results.price_moves });
  results.price_catalogue = await priceCatalogue;
  console.info("Scheduled recovery", { job: "price_catalogue", ...results.price_catalogue });
  // The purge counts toward a healthy run like every other job.
  results.accounting = await accounting;
  console.info("Scheduled recovery", { job: "accounting", ...results.accounting });
  results.daily_digest = await digest;
  console.info("Scheduled recovery", { job: "daily_digest", ...results.daily_digest });
  results.weekly_report = await weekly;
  console.info("Scheduled recovery", { job: "weekly_report", ...results.weekly_report });
  results.stock_email = await stockEmail;
  console.info("Scheduled recovery", { job: "stock_email", ...results.stock_email });
  results.checkouts = await checkouts;
  console.info("Scheduled recovery", { job: "checkouts", ...results.checkouts });
  results.saldo_loads = await saldoLoads;
  console.info("Scheduled recovery", { job: "saldo_loads", ...results.saldo_loads });
  results.pickup_ready = await pickupReady;
  console.info("Scheduled recovery", { job: "pickup_ready", ...results.pickup_ready });
  const drained = await tickets;
  console.info("Scheduled recovery", { job: "tickets", ...drained });
  return { results, drained };
}

async function idleRecovery(db: ReturnType<typeof createAdminClient>): Promise<Awaited<ReturnType<typeof runJobs>> | null> {
  try {
    const { data, error } = await db.rpc("recovery_work_due_v1").abortSignal(AbortSignal.timeout(1500)).single();
    if (error || !data || typeof data !== "object") return null;
    const due = data as Record<string, unknown>;
    const mode = stripeLiveMode() ? "live" : "test";
    const flags = ["stock", "fees", "disputes", "trial_reminders", "daily_digest", "order_refunds", "duplicate_refunds",
      "unpaid_subscriptions", "lapsed_subscriptions", "missing_periods", "unlinked_subscriptions",
      `checkout_bound_${mode}`, `checkout_unbound_${mode}`, "price_recipients", "price_notices",
      "price_moves", "price_catalogue", "accounting", "ticket_emails", "ticket_expiry"];
    if (!flags.every(flag => due[flag] === false)) return null;
    const { refunds_needs_review: refunds, checkouts_needs_review: checkouts } = due;
    if (typeof refunds !== "number" || !Number.isSafeInteger(refunds) || refunds < 0 ||
        typeof checkouts !== "number" || !Number.isSafeInteger(checkouts) || checkouts < 0) return null;
    if ((await stockEmailWork(db, new Date(), AbortSignal.timeout(1500))).length) return null;
    if (await saldoRecoveryDue(db, AbortSignal.timeout(1500))) return null;
    const saldoReview = await saldoReviewCount(db, AbortSignal.timeout(1500));
    // A ready notice is due: run now rather than at the top of the hour. The
    // contact purge waits for the hourly full run.
    const { data: notice, error: noticeError } = await db.rpc("pickup_ready_due_v1").abortSignal(AbortSignal.timeout(1500));
    if (noticeError || notice !== false) return null;
    const { data: weekly, error: weeklyError } = await db.rpc("weekly_reports_work_v1").abortSignal(AbortSignal.timeout(1500));
    if (weeklyError || weekly !== false) return null;

    const empty = (age_basis = "created_at"): RecoveryResult => ({
      done: 0, pending: 0, failed: 0, oldest_pending_at: null, oldest_pending_age_seconds: null, age_basis,
    });
    return {
      results: {
        stock: empty(), refunds: { ...empty(), needs_review: refunds }, fees: empty("enqueued_at"),
        subscriptions: empty("restaurant_created_at_upper_bound"), disputes: empty(), trial_reminders: empty(),
        price_recipients: empty(), price_notices: empty(), price_moves: empty(), price_catalogue: empty(),
        accounting: empty("retention_expired_at"), daily_digest: empty("restaurant local 07:00"),
        weekly_report: empty(WEEKLY_AGE_BASIS),
        stock_email: empty(STOCK_EMAIL_AGE_BASIS), pickup_ready: empty("next_attempt_at"),
        checkouts: { ...empty(), needs_review: checkouts },
        saldo_loads: { ...empty(), needs_review: saldoReview },
      },
      // The full drain reports missing mail configuration even on an empty queue.
      drained: { claimed: 0, sent: 0, retrying: 0, failed: 0, released: 0, expired: 0, errors: mailConfigured() ? 0 : 1 },
    };
  } catch {
    return null;
  }
}

/**
 * Callers, all checked here: Vercel's daily cron and the database's
 * five-minute pg_cron job (a one-time signature), and GitHub's best-effort
 * backup schedule (a one-time OIDC token). Vercel uses `Bearer CRON_SECRET`.
 * Everything else is refused.
 */
async function recover(request: Request) {
  const scheduled = request.headers.has("x-recover-signature") && await signedRecoveryAuthorized(request, createAdminClient());
  let backupHealth: ReturnType<typeof schedulerHealth> | null = null;
  if (!scheduled && !cronAuthorized(request)) {
    // One call claims the one-time token and reads the database's last healthy run.
    const github = await githubCronAuthorized(request);
    if (github.status === "unavailable") return NextResponse.json({ error: "Service unavailable" }, { status: 503 });
    if (github.status !== "authorized") return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    backupHealth = process.env.VERCEL_ENV === "production" ? schedulerHealth(true, github.heartbeatAt, false) : null;
    if (backupHealth?.ok) return NextResponse.json({ skipped: "database_healthy", scheduler: backupHealth }, noStore);
  }
  const db = createAdminClient();
  // Safety net: the first run of every hour, and Vercel's daily cron, run every
  // job whatever the probe says, so a probe that drifts from a job's own
  // predicate delays that job by an hour at most, never forever.
  const fullRun = !scheduled || new Date().getUTCMinutes() < 5;
  const { results, drained } = (fullRun ? null : await idleRecovery(db)) ?? await runJobs();
  const ok = Object.values(results).every(r => r.failed === 0 && !r.observation_failed && r.pending !== null) &&
    drained !== null && drained.failed === 0 && drained.expired === 0 && drained.errors === 0;
  if (scheduled && ok) {
    const { error } = await db.from("recovery_runs").insert({ source: "database", ok: true });
    if (error) console.error("Could not record scheduled recovery", error.message);
    await db.from("recovery_runs").delete().lt("at", new Date(Date.now() - 7 * 86_400_000).toISOString());
  }
  const health = backupHealth ?? (process.env.VERCEL_ENV === "production"
    ? await databaseSchedulerHealth(db) : schedulerHealth(false, null, false));
  return NextResponse.json({ jobs: results, tickets: drained, scheduler: health }, noStore);
}

export const GET = recover;
/** pg_net's `net.http_post` from the database's schedule. */
export const POST = recover;
