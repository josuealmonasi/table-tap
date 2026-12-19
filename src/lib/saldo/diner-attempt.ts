/**
 * A Saldo payment a diner sent and has no answer for, remembered on the phone.
 *
 * The server recognises a resend by its key, so the retry must be the same
 * request. The card code is never part of it: it is a credential, and a lost
 * phone must not hold one.
 */
export interface DinerAttempt { key: string; orderIds: string[]; maxCents: number }

const storageKey = (restaurantId: string, tableId: string) => `tt-saldo-pay:${restaurantId}:${tableId}`;

export function recallAttempt(restaurantId: string, tableId: string): DinerAttempt | null {
  try {
    const saved = JSON.parse(window.localStorage.getItem(storageKey(restaurantId, tableId)) ?? "null") as Partial<DinerAttempt> | null;
    if (!saved || typeof saved.key !== "string" || !Number.isSafeInteger(saved.maxCents)) return null;
    if (!Array.isArray(saved.orderIds) || !saved.orderIds.every(id => typeof id === "string")) return null;
    return { key: saved.key, orderIds: saved.orderIds, maxCents: saved.maxCents! };
  } catch {
    return null;
  }
}

export function rememberAttempt(restaurantId: string, tableId: string, { key, orderIds, maxCents }: DinerAttempt): void {
  try {
    window.localStorage.setItem(storageKey(restaurantId, tableId), JSON.stringify({ key, orderIds, maxCents }));
  } catch { /* Storage can be blocked: the open screen still holds it. */ }
}

export function forgetAttempt(restaurantId: string, tableId: string): void {
  try { window.localStorage.removeItem(storageKey(restaurantId, tableId)); } catch { /* As above. */ }
}
