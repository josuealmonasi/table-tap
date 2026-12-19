import type Stripe from "stripe";
import { stripeRefusedOutright } from "@/lib/platform-fee";
import type { createAdminClient } from "@/lib/supabase/admin";
import { RecoveryEvidenceError } from "./evidence-error";

// Items per page. Every item still stops at the job's time budget, so a larger
// page only lets a fast queue (stock, settled refunds) clear more per run; it
// was ten, and a queue growing by more than ten a day never caught up.
export const BATCH_SIZE = 25;
export const JOB_BUDGET_MS = 10_000;
const OVERDUE_SECONDS = 6 * 3600;
export const RECOVERY_REVIEW_THRESHOLD = 3;

export interface RecoveryContext {
  db: ReturnType<typeof createAdminClient>;
  client: Stripe;
  deadline: number;
}
export interface PendingItem { restaurant_id: string; created_at: string }
export interface ReviewableItem extends PendingItem { id: string; recovery_failures?: number | null }
export interface Snapshot<T> { data: T[] | null; count: number | null; error: { message: string } | null }
export interface RecoveryResult {
  done: number;
  pending: number | null;
  failed: number;
  needs_review?: number;
  oldest_pending_at: string | null;
  oldest_pending_age_seconds: number | null;
  age_basis: string;
  observation_failed?: boolean;
}
export type RecoveryJob = (context: RecoveryContext) => Promise<RecoveryResult>;

const REVIEW_TABLES = ["diner_checkouts", "refund_attempts", "refund_due_attempts", "saldo_fundings",
  "saldo_refund_obligations", "saldo_refunds", "saldo_refund_attempts", "saldo_charge_reads", "saldo_clawbacks"] as const;
export type ReviewTable = typeof REVIEW_TABLES[number];
/** A saldo refund has no streak of its own: its attempts do. Nor has a clawback: its charge's reading or its dispute does. */
type TrackedTable = Exclude<ReviewTable, "saldo_refunds" | "saldo_clawbacks">;

export function trackRecoveryFailures({ db }: RecoveryContext, table: TrackedTable) {
  return async (item: ReviewableItem, permanentFailure: boolean): Promise<boolean> => {
    const previous = item.recovery_failures ?? null;
    if ((!permanentFailure && previous === null) || previous === RECOVERY_REVIEW_THRESHOLD) return false;
    const next = permanentFailure ? (previous ?? 0) + 1 : null;
    // A concurrent run that read the same streak must not count that snapshot twice.
    const { data, error } = table === "saldo_refund_attempts"
      // The server may not write that table: the SQL makes the same guarded change.
      ? await db.rpc("saldo_count_attempt_failure_v1", { p_restaurant: item.restaurant_id, p_attempt: item.id,
        p_previous: previous, p_next: next })
      : table === "saldo_charge_reads"
      ? await db.rpc("saldo_count_charge_read_failure_v1", { p_restaurant: item.restaurant_id, p_read: item.id,
        p_previous: previous, p_next: next })
      : await streakUpdate(db, table, item, previous, next);
    if (error) throw new Error(error.message);
    if (!data || next !== RECOVERY_REVIEW_THRESHOLD) return false;
    console.warn("Recovery item needs review", { table, id: item.id, restaurant_id: item.restaurant_id });
    return true;
  };
}

function streakUpdate(db: RecoveryContext["db"], table: Exclude<TrackedTable, "saldo_refund_attempts" | "saldo_charge_reads">, item: ReviewableItem,
  previous: number | null, next: number | null) {
  const update = db.from(table).update({ recovery_failures: next })
    .eq("id", item.id).eq("restaurant_id", item.restaurant_id);
  const guarded = previous === null ? update.is("recovery_failures", null) : update.eq("recovery_failures", previous);
  return guarded.select("id").maybeSingle();
}

function isPermanentRecoveryError(error: unknown): boolean {
  if (error instanceof RecoveryEvidenceError) return true;
  if (!error || typeof error !== "object" || !("type" in error) || error.type !== "StripeInvalidRequestError") return false;
  return stripeRefusedOutright(error);
}

export async function countRecoveryReview(db: RecoveryContext["db"], tables: readonly ReviewTable[] = REVIEW_TABLES,
  signal?: AbortSignal): Promise<number> {
  const counts = await Promise.all(tables.map(async table => {
    const query = db.from(table).select("id", { count: "exact", head: true });
    // A saldo refund Stripe failed is still owed: it needs a person as much as a stuck row does.
    const filtered = table === "saldo_refund_obligations"
      ? query.or(`recovery_failures.eq.${RECOVERY_REVIEW_THRESHOLD},status.eq.failed`)
      : table === "saldo_refunds" ? query.eq("status", "failed")
      // A dispute whose figures contradict its top-up: frozen until someone looks.
      : table === "saldo_clawbacks" ? query.eq("status", "review")
      : query.eq("recovery_failures", RECOVERY_REVIEW_THRESHOLD);
    const { count, error } = await (signal ? filtered.abortSignal(signal) : filtered);
    if (error || count === null) throw new Error(`${table}: ${error?.message ?? "Missing recovery review count"}`);
    return count;
  }));
  return counts.reduce((total, count) => total + count, 0);
}

export async function reportRecoveryReview(
  db: RecoveryContext["db"], result: RecoveryResult, tables: readonly ReviewTable[],
): Promise<RecoveryResult> {
  try { return { ...result, needs_review: await countRecoveryReview(db, tables) }; }
  catch (error) {
    console.error("Recovery review count failed", error);
    return { ...result, failed: result.failed + 1, observation_failed: true };
  }
}

export async function isolateJob(name: string, run: () => Promise<RecoveryResult>): Promise<RecoveryResult> {
  try { return await run(); }
  catch (error) {
    console.error("Recovery job failed", name, error);
    return { done: 0, pending: null, failed: 1, oldest_pending_at: null,
      oldest_pending_age_seconds: null, age_basis: "unknown", observation_failed: true };
  }
}

/** One job's result from several sources sharing its budget: an unknown
 * source count stays unknown, and the oldest pending item of any source wins. */
export function combineResults(results: RecoveryResult[], ageBasis: string): RecoveryResult {
  const oldest = results.filter(r => r.oldest_pending_at).sort((a, b) => a.oldest_pending_at!.localeCompare(b.oldest_pending_at!))[0];
  return { done: results.reduce((n, r) => n + r.done, 0), failed: results.reduce((n, r) => n + r.failed, 0),
    pending: results.some(r => r.pending === null) ? null : results.reduce((n, r) => n + r.pending!, 0),
    oldest_pending_at: oldest?.oldest_pending_at ?? null, oldest_pending_age_seconds: oldest?.oldest_pending_age_seconds ?? null,
    age_basis: ageBasis, ...(results.some(r => r.observation_failed) ? { observation_failed: true } : {}) };
}

/** Reserve time to count what remains, rather than calling a partial batch a drained queue. */
export function hasTime(context: RecoveryContext): boolean {
  return Date.now() < context.deadline - 2000;
}

export async function runBatch<T extends PendingItem>(
  name: string, context: RecoveryContext, load: (limit: number, offset?: number) => PromiseLike<Snapshot<T>>,
  recover: (item: T) => Promise<boolean | number>, ageBasis = "created_at",
  options?: { onOverdue?: (item: T) => Promise<void>; trackFailures?: (item: T, permanentFailure: boolean) => Promise<boolean> },
): Promise<RecoveryResult> {
  const { onOverdue, trackFailures } = options ?? {};
  const result: RecoveryResult = { done: 0, pending: null, failed: 0,
    oldest_pending_at: null, oldest_pending_age_seconds: null, age_basis: ageBasis };
  let batch = await load(BATCH_SIZE);
  if (batch.error) throw new Error(`${name} discovery failed: ${batch.error.message}`);
  if (batch.count === 0 && batch.data?.length === 0) return { ...result, pending: 0 };
  // Persistently unpaid subscriptions and review-only fees stay queued, so a
  // fixed first page would hide everyone behind them. The page is drawn at
  // random: a clock-based rotation aligned with the schedule, and a daily run
  // advanced 144 ten-minute buckets and drew the same page every day (E1).
  const pages = Math.ceil((batch.count ?? 0) / BATCH_SIZE);
  const offset = pages > 1 ? Math.floor(Math.random() * pages) * BATCH_SIZE : 0;
  if (offset) batch = await load(BATCH_SIZE, offset);
  if (batch.error) throw new Error(`${name} discovery failed: ${batch.error.message}`);
  // The oldest global row is only a metric. Every still-pending overdue
  // case on the bounded rotating page needs its own reminder, across tenants.
  for (const item of batch.data ?? []) {
    let done = false;
    if (hasTime(context)) {
      let failed = false;
      let permanentFailure = false;
      try {
        const recovered = await recover(item);
        result.done += Number(recovered);
        done = Boolean(recovered);
      } catch (error) {
        failed = true;
        permanentFailure = Boolean(trackFailures) && isPermanentRecoveryError(error);
        console.error("Recovery item failed", name, item.restaurant_id, error);
      }
      let needsReview = false;
      // Leave the saved streak alone when the evidence could not be checked.
      if (trackFailures && (!failed || permanentFailure)) {
        try { needsReview = await trackFailures(item, permanentFailure); }
        catch (error) {
          failed = true;
          console.error("Could not record recovery outcome", name, item.restaurant_id, error);
        }
      }
      if (failed && !needsReview) result.failed++;
    }
    // Only duplicate-payment refunds have an existing matching bell kind.
    // Reusing a stock warning for a stuck fee would send owners to stock.
    if (onOverdue && !done && (Date.now() - Date.parse(item.created_at)) / 1000 > OVERDUE_SECONDS) {
      try { await onOverdue(item); }
      catch (error) { result.failed++; console.error("Recovery reminder failed", name, error); }
    }
  }
  try {
    const remaining = await load(1);
    if (remaining.error || remaining.count === null) throw new Error(remaining.error?.message ?? "Missing queue count");
    result.pending = remaining.count;
    const oldest = remaining.data?.[0];
    if (oldest) {
      result.oldest_pending_at = oldest.created_at;
      result.oldest_pending_age_seconds = Math.max(0, Math.floor((Date.now() - Date.parse(oldest.created_at)) / 1000));
      if (result.oldest_pending_age_seconds > OVERDUE_SECONDS) {
        console.warn("Recovery overdue", { job: name, restaurant_id: oldest.restaurant_id,
          oldest_pending_at: oldest.created_at, age_basis: ageBasis });
      }
    }
  } catch (error) {
    result.failed++;
    result.observation_failed = true;
    console.error("Recovery observation failed", name, error);
  }
  return result;
}
