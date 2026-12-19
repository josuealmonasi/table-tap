import { FACTURAS_PATH } from "@/lib/facturas-access";

/**
 * Where sign-in may send someone afterwards, besides the usual dashboard.
 *
 * Allow each destination in full:
 *
 * - The assigned-tier pay link (src/app/api/billing/assigned/route.ts): an
 *   owner who opened that email signed out landed on the dashboard and lost
 *   the checkout they were sent to pay (review 2026-11-17, finding 6).
 * - One order on Cuentas, `/dashboard/bills?order=<uuid>`: the link inside a
 *   ticket's QR. A cashier who scanned it with the phone's own camera while
 *   signed out was sent to sign in and then lost the order (owner report
 *   2026-12-01).
 *
 * - The Facturas inbox.
 *
 * Anything else is refused, so `?next=` can never point sign-in at another
 * site or page. The patterns are anchored and allow no extra parameters.
 */
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const ALLOWED = [
  new RegExp(`^/api/billing/assigned\\?plan=[a-z]+&a=${UUID}$`),
  new RegExp(`^/dashboard/bills\\?order=${UUID}$`),
];

export function safeLoginNext(value: unknown): string | null {
  if (value === FACTURAS_PATH) return FACTURAS_PATH;
  return typeof value === "string" && ALLOWED.some(pattern => pattern.test(value)) ? value : null;
}

/** The way back to a scanned order after sign-in, or null when `order` is not an order id. */
export function billsReturnPath(order: unknown): string | null {
  return safeLoginNext(typeof order === "string" ? `/dashboard/bills?order=${order.toLowerCase()}` : null);
}
