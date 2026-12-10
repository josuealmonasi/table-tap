import { createHash } from "node:crypto";
import type { NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { isValidEmail, normalizeEmail } from "@/lib/email";
import { capName } from "@/lib/notes";
import type { createAdminClient } from "@/lib/supabase/admin";

/**
 * Order ahead at checkout: who collects the order and whether the restaurant
 * takes one now. A pickup is prepaid online, ASAP only, and never has a table,
 * a sitting or an account (schema.sql, "Order ahead (pickup)").
 */

/** Why no pickup can be taken now, as `pickup_intake_v1` and `create_pickup_order_v1` answer it. */
export type PickupRefusal = "off" | "paused" | "closed" | "full";

/** Who collects it, normalized: the name to call, and optional contact for this order only. */
export interface PickupContact {
  name: string;
  email: string | null;
  phone: string | null;
}

/** The phone shape `order_pickup_private` accepts: an optional +, then 7 to 15 digits. */
const PHONE = /^\+?[0-9]{7,15}$/;

/**
 * The pickup details a request sent, or null when they are not usable. A name
 * is required; an email and a phone are optional, but one that is sent must be
 * real — saving a typo would promise a ready notice nobody receives.
 */
export function pickupContact(raw: unknown): PickupContact | null {
  if (!raw || typeof raw !== "object") return null;
  const { name, email, phone } = raw as Record<string, unknown>;
  const cleanName = typeof name === "string" ? capName(name) : undefined;
  if (!cleanName) return null;
  let cleanEmail: string | null = null;
  if (email !== undefined && email !== null && email !== "") {
    if (typeof email !== "string" || !isValidEmail(email)) return null;
    cleanEmail = normalizeEmail(email);
  }
  let cleanPhone: string | null = null;
  if (phone !== undefined && phone !== null && phone !== "") {
    if (typeof phone !== "string") return null;
    cleanPhone = phone.replace(/[\s().-]/g, "");
    if (!PHONE.test(cleanPhone)) return null;
  }
  return { name: cleanName, email: cleanEmail, phone: cleanPhone };
}

/**
 * The part of a retry's identity that only a pickup has: the mode, the timing
 * and who collects it. A retry with other details is another request, and a
 * table or counter request can never resume a pickup (nor the reverse).
 */
export function pickupScope(contact: PickupContact): string {
  const details = JSON.stringify(["pickup", "asap", contact.name, contact.email, contact.phone]);
  return `pickup:${createHash("sha256").update(details).digest("hex")}`;
}

/** Whether the restaurant takes a pickup now (`pickup_intake_v1`), or why not. */
export async function pickupIntake(
  db: ReturnType<typeof createAdminClient>,
  restaurantId: string,
): Promise<PickupRefusal | null> {
  const { data, error } = await db.rpc("pickup_intake_v1", { p_restaurant: restaurantId });
  if (error) throw new Error(`Could not read pickup intake: ${error.message}`);
  return (data as PickupRefusal | null) ?? null;
}

/** The diner's answer to a refused pickup. */
export async function refusePickup(refusal: PickupRefusal): Promise<NextResponse> {
  switch (refusal) {
    case "paused": return await apiError("apiErr.notAccepting", 409);
    case "closed": return await apiError("apiErr.pickupClosed", 409);
    case "full": return await apiError("apiErr.pickupBusy", 429);
    default: return await apiError("apiErr.pickupUnavailable", 409);
  }
}
