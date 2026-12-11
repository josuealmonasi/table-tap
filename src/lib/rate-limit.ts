import { createHmac } from "node:crypto";
import type { NextRequest } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";

// Shared, DB-backed rate limiting for the public (anon-callable) API routes.
// Backed by the rate_limits table + rate_limit_hit() so it works across
// serverless instances, using the secret key. By default it fails OPEN: if the
// limiter itself errors we let the request through rather than freeze a real
// customer's screen. A limit that is the only thing between a caller and
// guessing a code or sending mail fails CLOSED instead (`onError: "refuse"`):
// there, a limiter that cannot count is a limiter that is switched off.

/**
 * How many phones one address can be.
 *
 * Every limit here is keyed by address, and a restaurant's Wi-Fi puts the
 * whole room behind a single one. The routes a diner's screen polls were sized
 * for one phone: the tracker's 120 a minute was ten open trackers, or thirty
 * diners on the menu following one order each. A busy room ran out together,
 * and every screen behind that address stopped updating.
 */
export const PHONES_PER_ADDRESS = 30;

/**
 * A limit for a polled route, from what one phone asks of it in a minute:
 * the whole room, doubled for what a poll does not count (a reload on focus,
 * a read after every action).
 */
export function forTheRoom(perPhone: number): number {
  return perPhone * 2 * PHONES_PER_ADDRESS;
}

/**
 * How many tables one address can be.
 *
 * `PHONES_PER_ADDRESS` is the room counted in phones; this is the room counted
 * in parties. Thirty phones sit at about ten tables, and what a diner writes —
 * paying, dividing the bill, calling the waiter, asking for a receipt — is
 * written for a table.
 */
export const TABLES_PER_ADDRESS = 10;

/**
 * Who is asking, as a rate limit needs to know it and as nothing else can.
 *
 * A limit only needs to tell that two requests came from the same place
 * within its window. It used to key on the caller's IP address itself, which
 * put every diner's address in the database — kept for ever, and named nowhere
 * in the privacy notice. A keyed hash answers the same question: the same
 * address gives the same key, and without the server's secret the key cannot
 * be turned back into the address. `rate_limit_hit` clears windows older than
 * a day, and the notice says both.
 */
export function clientKey(req: NextRequest): string {
  const fwd = req.headers.get("x-forwarded-for");
  const address = fwd ? fwd.split(",")[0].trim() : (req.headers.get("x-real-ip") ?? "unknown");
  return createHmac("sha256", process.env.SUPABASE_SECRET_KEY ?? "")
    .update(address)
    .digest("hex")
    .slice(0, 20);
}

/**
 * What a limit answers when it cannot count. Pass "refuse" where the limit is
 * what stops a caller guessing a code (a coupon, a card, a payment or
 * confirmation token) or sending mail. These used to let every request through
 * when the limiter's backend failed, so an outage of the counter was an open
 * door (Codex facturas review, 2026-12-08).
 */
export type OnLimiterError = "allow" | "refuse";

/**
 * Records a hit for `bucket` and reports whether it now exceeds `limit` within
 * the rolling `windowSeconds`. On a limiter error it answers by `onError`:
 * allow (the default, for reads a screen polls) or refuse.
 */
export async function isRateLimited(
  bucket: string,
  limit: number,
  windowSeconds: number,
  onError: OnLimiterError = "allow",
): Promise<boolean> {
  try {
    const { data, error } = await createAdminClient().rpc("rate_limit_hit", {
      p_bucket: bucket,
      p_window_seconds: windowSeconds,
    });
    if (error || typeof data !== "number" || !Number.isInteger(data) || data < 0) return onError === "refuse";
    return data > limit;
  } catch {
    return onError === "refuse";
  }
}

/** One coupon lookup budget per address, shared by validation and payment. */
export function isCouponGuessLimited(req: NextRequest): Promise<boolean> {
  return isRateLimited(`coupon:${clientKey(req)}`, 10, 60, "refuse");
}

/**
 * The key for one table behind one address: a single keyed hash of the two,
 * so the row it opens names neither — and, as the privacy notice says of the
 * address code, no order, account or person either. No table is the counter,
 * which is one place.
 */
function tableKey(address: string, tableId: string | null | undefined): string {
  return createHmac("sha256", process.env.SUPABASE_SECRET_KEY ?? "")
    // One table, one counter: the database matches a UUID in any case, so an
    // upper-case spelling of the same id opened a second allowance (Codex
    // review bl40, finding 5).
    // A body can carry anything where a table id belongs. A non-string is no
    // table: it counts against the counter rather than throwing a 500 before
    // the route has read the body (resilience sweep 2026-12-11).
    .update(`${address}|${(typeof tableId === "string" && tableId.toLowerCase()) || "counter"}`)
    .digest("hex")
    .slice(0, 20);
}

/**
 * Whether a diner's write is over the room's ceiling — the first of two counts.
 *
 * A write is counted per table, with a ceiling for the whole address.
 *
 * Every write limit was keyed by the address alone and sized for one phone,
 * and a restaurant's Wi-Fi puts the room behind one address: every table in
 * it shared ten payments a minute, and the eleventh was told to wait. Each
 * table now has, from each
 * address, the allowance one phone had, and the address as a whole has
 * `TABLES_PER_ADDRESS` times that — a full room is not throttled, and one
 * client hammering one table still is.
 *
 * The room is counted first, before the body is even read, so a caller
 * inventing table ids meets the ceiling before each new id opens a counter of
 * its own; `isTableLimited` counts the table once the route knows it.
 */
export async function isRoomLimited(
  req: NextRequest,
  name: string,
  perTable: number,
  windowSeconds = 60,
  onError: OnLimiterError = "allow",
): Promise<boolean> {
  return isRateLimited(`${name}:${clientKey(req)}`, perTable * TABLES_PER_ADDRESS, windowSeconds, onError);
}

/** The second count: this table behind this address. After `isRoomLimited`, never instead of it. */
export async function isTableLimited(
  req: NextRequest,
  name: string,
  tableId: string | null | undefined,
  perTable: number,
  windowSeconds = 60,
  onError: OnLimiterError = "allow",
): Promise<boolean> {
  return isRateLimited(`${name}:${tableKey(clientKey(req), tableId)}`, perTable, windowSeconds, onError);
}

/**
 * Pickup attempts from one address at one restaurant: ten in ten minutes.
 *
 * A pickup is ordered from anywhere, so it gets no room allowance; what it
 * holds while unpaid (stock, a coupon use, one of the restaurant's twenty
 * pickup slots) is what an address hammering one restaurant would take from
 * everybody else. Fails CLOSED: a limiter that cannot count lets nothing
 * through. The key names neither the address nor the restaurant.
 */
export function isPickupLimited(req: NextRequest, restaurantId: string): Promise<boolean> {
  return isRateLimited(`pickup:${pickupClientKey(req, restaurantId)}`, 10, 600, "refuse");
}

/**
 * This address at this restaurant, as the pickup limiter counts it: a keyed
 * hash of the two, so it names neither. `create_pickup_order_v2` stores it on
 * the pickup to allow each client two unpaid pickups at once. The restaurant
 * id must already be the canonical lower-case UUID.
 */
export function pickupClientKey(req: NextRequest, restaurantId: string): string {
  return createHmac("sha256", process.env.SUPABASE_SECRET_KEY ?? "")
    .update(`${clientKey(req)}|pickup|${restaurantId}`)
    .digest("hex")
    .slice(0, 20);
}
