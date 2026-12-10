/** How long a phone waits for Stripe to confirm a card payment before giving up politely. */
export const SETTLING_WAIT_MS = 60_000;
/** First retry delay. Subsequent polls back off to ten seconds apart. */
export const SETTLING_RETRY_MS = 2_000;
const MAX_SETTLING_RETRY_MS = 10_000;
const RECEIPT_URL = "/api/receipt";

export interface ReceiptAnswer {
  ok: boolean;
  status: number;
  data: { error?: string; settling?: boolean; html?: string; version?: unknown; [key: string]: unknown };
  /** Still being confirmed when the wait ran out. */
  stillSettling: boolean;
  /** The 80 mm ticket, when the request asked for `format: "pdf"`. */
  pdf?: Blob;
}

interface Options {
  factura?: boolean;
  signal?: AbortSignal;
  /** Called once, the first time the server says the payment is still being confirmed. */
  onSettling?: () => void;
  waitMs?: number;
  retryMs?: number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

function pause(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", abort);
      resolve();
    }, ms);
    function abort() {
      clearTimeout(timer);
      reject(signal?.reason);
    }
    signal?.addEventListener("abort", abort, { once: true });
  });
}

/** Wait for a pending card payment using the receipt's authorized status read. */
export async function requestReceipt(body: Record<string, unknown>, options: Options = {}): Promise<ReceiptAnswer> {
  const { signal, onSettling, waitMs = SETTLING_WAIT_MS, retryMs = SETTLING_RETRY_MS, sleep = pause } = options;
  const deadline = Date.now() + waitMs;
  async function post(url: string, payload: Record<string, unknown>): Promise<ReceiptAnswer> {
    signal?.throwIfAborted();
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal,
    });
    if (res.ok && res.headers.get("content-type") === "application/pdf") {
      const pdf = await res.blob();
      signal?.throwIfAborted();
      const header = res.headers.get("x-receipt-version");
      let version: unknown;
      try { version = header ? JSON.parse(decodeURIComponent(header)) : undefined; } catch { version = undefined; }
      return { ok: true, status: res.status, data: version ? { version } : {}, stillSettling: false, pdf };
    }
    const data = (await res.json().catch(() => ({}))) as ReceiptAnswer["data"];
    signal?.throwIfAborted();
    return { ok: res.ok, status: res.status, data, stillSettling: res.status === 409 && data.settling === true };
  }

  const url = options.factura ? `${RECEIPT_URL}?factura=1` : RECEIPT_URL;
  let answer = await post(url, body);
  if (!answer.stillSettling) return answer;
  onSettling?.();
  const target = { orderId: body.orderId, orderIds: body.orderIds };
  let delay = retryMs;
  while (answer.stillSettling) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    await sleep(Math.min(delay, remaining), signal);
    const status = await post(`${RECEIPT_URL}?status=1`, target);
    if (status.ok) return await post(url, body);
    // A refused status read (429 from the room limit, a 5xx) says nothing about
    // the receipt: keep the last 'confirming' answer and wait until the deadline.
    if (status.stillSettling) answer = status;
    delay = Math.min(delay * 2, MAX_SETTLING_RETRY_MS);
  }
  return answer;
}
