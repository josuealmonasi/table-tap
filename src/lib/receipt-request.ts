/** How long a phone waits for Stripe to confirm a card payment before giving up politely. */
export const SETTLING_WAIT_MS = 60_000;
/** How often it asks again meanwhile. */
export const SETTLING_RETRY_MS = 2_000;

export interface ReceiptAnswer {
  ok: boolean;
  status: number;
  data: { error?: string; settling?: boolean; html?: string; version?: unknown; [key: string]: unknown };
  /** Still being confirmed when the wait ran out. */
  stillSettling: boolean;
}

interface Options {
  signal?: AbortSignal;
  /** Called once, the first time the server says the payment is still being confirmed. */
  onSettling?: () => void;
  waitMs?: number;
  retryMs?: number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

function pause(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
  });
}

/**
 * POST /api/receipt, waiting out a card payment Stripe has not confirmed yet.
 *
 * Stripe sends the diner back to the order before its webhook marks the order
 * paid. The route answers that window with 409 `settling`, and this asks
 * again every couple of seconds instead of showing an error to somebody who
 * has just paid (2026-12-01: they read "No encontrado").
 */
export async function requestReceipt(body: Record<string, unknown>, options: Options = {}): Promise<ReceiptAnswer> {
  const { signal, onSettling, waitMs = SETTLING_WAIT_MS, retryMs = SETTLING_RETRY_MS, sleep = pause } = options;
  const started = Date.now();
  let told = false;
  for (;;) {
    const res = await fetch("/api/receipt", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal,
    });
    const data = (await res.json().catch(() => ({}))) as ReceiptAnswer["data"];
    const settling = res.status === 409 && data.settling === true;
    if (!settling) return { ok: res.ok, status: res.status, data, stillSettling: false };
    if (!told) { told = true; onSettling?.(); }
    if (Date.now() - started + retryMs > waitMs) return { ok: false, status: res.status, data, stillSettling: true };
    await sleep(retryMs, signal);
  }
}
