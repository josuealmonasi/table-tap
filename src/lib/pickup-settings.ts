import type { NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { cleanSchedule, hasLiveSchedule, scheduleError, type MenuSchedule } from "@/lib/menu-schedule";
import { PICKUP_PREP_MAX, PICKUP_PREP_MIN } from "@/lib/pickup-limits";
import { planBlocks } from "@/lib/plan-guard";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * Order ahead's settings, saved through POST /api/settings but kept in their
 * own table (`restaurant_pickup_settings`, server-only). No row means off.
 *
 * The owner sets all three. A manager runs the floor, so they may switch
 * pickup off and on for the night and change the preparation time, as they
 * do for `accepting_orders` and the ticket times; the hours are the owner's.
 */
export const PICKUP_OWNER_FIELDS = ["pickup_enabled", "pickup_prep_minutes", "pickup_hours"] as const;
export const PICKUP_MANAGER_FIELDS = ["pickup_enabled", "pickup_prep_minutes"] as const;
const FIELDS = new Set<string>(PICKUP_OWNER_FIELDS);

/** The preparation time the database accepts (5–120 minutes). */
export { PICKUP_PREP_MAX, PICKUP_PREP_MIN };

interface PickupRow {
  enabled?: boolean;
  prep_minutes?: number;
  hours?: MenuSchedule | null;
}

/** Moves the pickup fields out of a settings body; what is left belongs to `restaurants`. */
export function takePickupFields(update: Record<string, unknown>): Record<string, unknown> {
  const taken: Record<string, unknown> = {};
  for (const key of Object.keys(update)) {
    if (!FIELDS.has(key)) continue;
    taken[key] = update[key];
    delete update[key];
  }
  return taken;
}

/**
 * A schedule as the menu-schedule helpers expect it: an object whose rules
 * are objects with `days` an array of whole weekdays 0–6. Checked before
 * `scheduleError`, which trusts the shape and would throw on anything else.
 */
function isScheduleShape(value: unknown): value is MenuSchedule {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const { rules } = value as { rules?: unknown };
  return Array.isArray(rules) && rules.every(rule => rule !== null && typeof rule === "object" && !Array.isArray(rule)
    && Array.isArray((rule as { days?: unknown }).days)
    && (rule as { days: unknown[] }).days.every(d => Number.isInteger(d) && (d as number) >= 0 && (d as number) <= 6));
}

/** The row to write, or the refusal for a value that cannot be saved. */
function pickupRow(fields: Record<string, unknown>): PickupRow | { error: string } {
  const row: PickupRow = {};
  if ("pickup_enabled" in fields) {
    if (typeof fields.pickup_enabled !== "boolean") return { error: "apiErr.invalidRequest" };
    row.enabled = fields.pickup_enabled;
  }
  if ("pickup_prep_minutes" in fields) {
    const minutes = Number(fields.pickup_prep_minutes);
    if (fields.pickup_prep_minutes === null || fields.pickup_prep_minutes === "" || !Number.isFinite(minutes)) {
      return { error: "apiErr.invalidRequest" };
    }
    row.prep_minutes = Math.round(Math.min(PICKUP_PREP_MAX, Math.max(PICKUP_PREP_MIN, minutes)));
  }
  if ("pickup_hours" in fields) {
    const hours = fields.pickup_hours;
    if (hours === null) row.hours = null;
    else if (!isScheduleShape(hours)) {
      return { error: "apiErr.invalidRequest" };
    } else {
      const error = scheduleError(hours as MenuSchedule);
      if (error) return { error };
      row.hours = cleanSchedule(hours as MenuSchedule);
    }
  }
  return row;
}

/**
 * Saves the pickup fields for this restaurant, or answers why not. Switching
 * pickup on needs the tier, live pickup hours and card payments, because a
 * pickup is paid online; switching it off never needs anything, so a
 * restaurant that lost the tier can still turn it off.
 */
export async function savePickupSettings(
  restaurantId: string,
  actorEmail: string | null | undefined,
  fields: Record<string, unknown>,
): Promise<NextResponse | null> {
  const row = pickupRow(fields);
  if ("error" in row) return await apiError(row.error, 400);
  const db = createAdminClient();

  const { data: saved, error: readError } = await db.from("restaurant_pickup_settings")
    .select("enabled, hours").eq("restaurant_id", restaurantId).maybeSingle();
  if (readError) return await apiError("apiErr.generic", 503);
  const enabled = row.enabled ?? Boolean(saved?.enabled);
  const hours = "hours" in row ? row.hours : (saved?.hours as MenuSchedule | null | undefined);
  if (enabled) {
    if (row.enabled === true) {
      const blocked = await planBlocks(restaurantId, "pickup");
      if (blocked) return blocked;
    }
    if (!hasLiveSchedule(hours)) return await apiError("apiErr.pickupNeedsHours", 409);
    const { data: place, error } = await db.from("restaurants")
      .select("stripe_account_id, stripe_charges_enabled").eq("id", restaurantId).maybeSingle();
    if (error) return await apiError("apiErr.generic", 503);
    if (row.enabled === true && (!place?.stripe_account_id || !place.stripe_charges_enabled)) {
      return await apiError("apiErr.pickupNeedsCard", 409);
    }
  }

  const { error } = await db.from("restaurant_pickup_settings").upsert({
    restaurant_id: restaurantId, ...row,
    updated_by: actorEmail ? actorEmail.slice(0, 200) : null, updated_at: new Date().toISOString(),
  }, { onConflict: "restaurant_id" });
  if (error) {
    // The database's own rule: on means live hours (a save that raced this one).
    if (error.code === "23514") return await apiError("apiErr.pickupNeedsHours", 409);
    console.error("pickup settings save failed:", error.message);
    return await apiError("apiErr.nameSave", 500);
  }
  return null;
}
