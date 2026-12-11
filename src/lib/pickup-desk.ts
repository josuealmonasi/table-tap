/**
 * The counter's view of order-ahead pickups: what the desk lists and how a
 * no-show is timed. Shared by the routes and the screens, so the button that
 * offers a no-show and the database that refuses an early one count the same
 * thirty minutes (resolve_pickup_no_show_v1).
 */

/** Minutes after the later of the promise and readiness before a no-show may be recorded. */
export const NO_SHOW_GRACE_MINUTES = 30;

/** One paid pickup still to hand over: no contact details, only what the counter calls out. */
export interface DeskPickup {
  orderId: string;
  /** The handoff reference the customer reads out (order_pickups.handoff_ref). */
  ref: string;
  name: string | null;
  /** confirmed = being made; ready = on the counter. */
  status: "confirmed" | "ready";
  promisedAt: string;
  readyAt: string | null;
  dishes: number;
  /** The ready email may or may not have arrived, and will not be resent. */
  noticeUncertain: boolean;
}

/** How a pickup ended, for history. */
export interface PickupOutcome {
  orderId: string;
  ref: string;
  status: "awaiting_payment" | "confirmed" | "ready" | "picked_up" | "no_show" | "cancelled";
  decision: "refund" | "keep" | null;
  /** A no-show refund still waiting on Stripe. */
  refundPending: boolean;
}

/** When a ready pickup may be recorded as a no-show, or null while it is not ready. */
export function noShowDueAt(pickup: Pick<DeskPickup, "status" | "promisedAt" | "readyAt">): Date | null {
  if (pickup.status !== "ready" || !pickup.readyAt) return null;
  const from = Math.max(Date.parse(pickup.promisedAt), Date.parse(pickup.readyAt));
  return new Date(from + NO_SHOW_GRACE_MINUTES * 60_000);
}

/** Ready first (someone may be standing there), then by the time promised. */
export function deskOrder(a: DeskPickup, b: DeskPickup): number {
  if (a.status !== b.status) return a.status === "ready" ? -1 : 1;
  return a.promisedAt.localeCompare(b.promisedAt);
}
