import type { SaldoRefundRequest } from "./refund-view";

/**
 * A Saldo refund that was sent and has no answer, remembered on this device.
 *
 * The server recognises a resend by its key and its sender, so the retry must
 * be the same request from the same login. It never holds the card's code.
 */
const storageKey = (restaurantId: string, userId: string): string => `tt-saldo-refund:${restaurantId}:${userId}`;

export function recallRefund(restaurantId: string, userId: string): SaldoRefundRequest | null {
  try {
    const saved = JSON.parse(window.localStorage.getItem(storageKey(restaurantId, userId)) ?? "null") as SaldoRefundRequest | null;
    if (!saved || typeof saved.body?.key !== "string" || !Number.isSafeInteger(saved.amountCents)) return null;
    return saved.path === "/api/saldo/refund" || saved.path === "/api/saldo/refund/settle" ? saved : null;
  } catch {
    return null;
  }
}

export function rememberRefund(restaurantId: string, userId: string, request: SaldoRefundRequest): void {
  try {
    window.localStorage.setItem(storageKey(restaurantId, userId), JSON.stringify(request));
  } catch { /* Storage can be blocked: the open screen still holds it. */ }
}

export function forgetRefund(restaurantId: string, userId: string): void {
  try { window.localStorage.removeItem(storageKey(restaurantId, userId)); } catch { /* As above. */ }
}

/** Answers given before the refund itself was looked at: an earlier send may still have gone through. */
export const refundStillUnknown = (status: number): boolean =>
  status >= 500 || status === 401 || status === 403 || status === 408 || status === 429;
