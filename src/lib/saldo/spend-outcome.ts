/** How an attempt to collect a quote ended, as a staff screen must treat it. */
export type SpendOutcome =
  | { state: "paid"; remainingCents: number | null }
  /** The server refused it: nothing was recorded. */
  | { state: "refused"; error: string; refusal?: string }
  /** No usable answer: it may have been recorded. */
  | { state: "unknown" };

interface SpendAnswer { error?: string; refusal?: string; remainingCents?: unknown; saldo?: { remainingCents?: unknown } }

/**
 * Read the answer to a collection. Only a first send is settled by any refusal.
 * After an unanswered one, a refusal counts only when the quote itself gave it:
 * a closed kitchen or a rate limit says nothing about the send before.
 */
export function spendOutcome(status: number, data: SpendAnswer, resent: boolean, fallback: string): SpendOutcome {
  if (status >= 200 && status < 300) {
    const left = data.remainingCents ?? data.saldo?.remainingCents;
    return { state: "paid", remainingCents: Number.isSafeInteger(left) ? (left as number) : null };
  }
  if (status >= 500 || (resent && !data.refusal)) return { state: "unknown" };
  return { state: "refused", error: data.error ?? fallback, refusal: data.refusal };
}
