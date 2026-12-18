import type { MenuSchedule } from "@/lib/menu-schedule";

/**
 * Order ahead on the customer's side: what the menu was told it may offer,
 * and the helpers the cart uses to quote it. Client-safe (no database).
 */

/** Pickup is open now: how long the kitchen takes, and the hours to show. */
export interface PickupOffer {
  prepMinutes: number;
  hours: MenuSchedule | null;
}

/** The query Stripe's cancel URL adds for a pickup (`card-session.ts`). */
export const PICKUP_RETURN_PARAM = "pickup";

/**
 * Whether the cart opens in pickup mode: only when the page offers pickup
 * AND the address says the diner chose it before (Stripe's cancel return).
 * A missing table, or anything else in the address, never chooses it.
 */
export function returnsToPickup(search: string, offer: PickupOffer | null | undefined): boolean {
  if (!offer) return false;
  return new URLSearchParams(search).get(PICKUP_RETURN_PARAM) === "1";
}

/** The time the order should be ready if paid now, in the restaurant's clock. */
export function pickupEta(now: Date, prepMinutes: number, timeZone: string | undefined, locale: string): string {
  const at = new Date(now.getTime() + prepMinutes * 60_000);
  return formatPickupTime(at, timeZone, locale);
}

/** Format a pickup time in the restaurant's clock and the customer's language. */
export function formatPickupTime(at: Date, timeZone: string | undefined, locale: string): string {
  const options: Intl.DateTimeFormatOptions = { hour: "2-digit", minute: "2-digit" };
  try {
    return at.toLocaleTimeString(locale, { ...options, timeZone });
  } catch {
    return at.toLocaleTimeString(locale, options);
  }
}

/** Who collects it, as `POST /api/checkout` expects it: empty optional fields left out. */
export function pickupDetails(name: string, email: string, phone: string): { name: string; email?: string; phone?: string } {
  return {
    name: name.trim(),
    ...(email.trim() ? { email: email.trim() } : {}),
    ...(phone.trim() ? { phone: phone.trim() } : {}),
  };
}
