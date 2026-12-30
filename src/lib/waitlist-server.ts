import type { NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { planBlocks } from "@/lib/plan-guard";
import { qrSvg } from "@/lib/qr";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  isWaitlistPhoneSeconds, isWaitlistQrMode, WAITLIST_PHONE_DEFAULT, type WaitlistBoard, type WaitlistPlace, type WaitlistQr, type WaitlistSettingsView,
} from "@/lib/waitlist";

/** Settings fields that live in `restaurant_waitlist_settings`; owner and manager both. */
export const WAITLIST_FIELDS = ["waitlist_enabled", "waitlist_qr_mode", "waitlist_phone_seconds", "waitlist_renew"] as const;

/** Moves the waitlist's fields out of a settings body; the rest belongs elsewhere. */
export function takeWaitlistFields(update: Record<string, unknown>): Record<string, unknown> {
  const taken: Record<string, unknown> = {};
  for (const key of WAITLIST_FIELDS) {
    if (!(key in update)) continue;
    taken[key] = update[key];
    delete update[key];
  }
  return taken;
}

/**
 * Saves the switch, the kind of QR, or a new printed key; answers why not.
 * Switching it on needs the tier; switching it off never does, so a restaurant
 * that moved down can still turn it off.
 */
export async function saveWaitlistSettings(
  restaurantId: string, actorEmail: string, fields: Record<string, unknown>,
): Promise<NextResponse | null> {
  const row: Record<string, unknown> = {};
  if ("waitlist_enabled" in fields) {
    if (typeof fields.waitlist_enabled !== "boolean") return await apiError("apiErr.invalidRequest", 400);
    row.enabled = fields.waitlist_enabled;
  }
  if ("waitlist_qr_mode" in fields) {
    if (!isWaitlistQrMode(fields.waitlist_qr_mode)) return await apiError("apiErr.invalidRequest", 400);
    row.qr_mode = fields.waitlist_qr_mode;
  }
  if ("waitlist_phone_seconds" in fields) {
    if (!isWaitlistPhoneSeconds(fields.waitlist_phone_seconds)) return await apiError("apiErr.invalidRequest", 400);
    row.phone_seconds = fields.waitlist_phone_seconds;
  }
  if ("waitlist_renew" in fields) {
    if (fields.waitlist_renew !== true) return await apiError("apiErr.invalidRequest", 400);
    row.qr_key = crypto.randomUUID().replaceAll("-", "");
  }
  if (row.enabled === true) {
    const blocked = await planBlocks(restaurantId, "waitlist");
    if (blocked) return blocked;
  }
  const { error } = await createAdminClient().from("restaurant_waitlist_settings").upsert({
    restaurant_id: restaurantId, ...row, updated_by: actorEmail.slice(0, 320), updated_at: new Date().toISOString(),
  }, { onConflict: "restaurant_id" });
  if (!error) return null;
  console.error("waitlist settings save failed:", error.message);
  return await apiError("apiErr.nameSave", 500);
}

/** A failed read throws: shown as off, a list with people on it would look closed. */
export async function readWaitlistSettings(restaurantId: string): Promise<WaitlistSettingsView> {
  const { data, error } = await createAdminClient().from("restaurant_waitlist_settings")
    .select("enabled, qr_mode, phone_seconds").eq("restaurant_id", restaurantId).maybeSingle();
  if (error) throw new Error(`Could not read the waitlist settings: ${error.message}`);
  return {
    enabled: data?.enabled === true,
    qrMode: isWaitlistQrMode(data?.qr_mode) ? data.qr_mode : "rotating",
    phoneSeconds: isWaitlistPhoneSeconds(data?.phone_seconds) ? data.phone_seconds : WAITLIST_PHONE_DEFAULT,
  };
}

/** How long a waiting phone waits before it asks again. Unread, the usual pace:
 * a group must not lose sight of its place over it. */
export async function waitlistPhoneSeconds(restaurantId: string): Promise<number> {
  try {
    return (await readWaitlistSettings(restaurantId)).phoneSeconds;
  } catch (error) {
    console.error("waitlist pace not read:", error);
    return WAITLIST_PHONE_DEFAULT;
  }
}

/** Switched on, on a tier that carries it. */
export async function waitlistOpen(restaurantId: string): Promise<boolean> {
  const { data, error } = await createAdminClient().rpc("waitlist_open_v1", { p_restaurant: restaurantId });
  if (error) throw new Error(`Could not read the waitlist: ${error.message}`);
  return data === true;
}

/** The QR to show right now; null before the restaurant ever switched it on. */
export async function waitlistQr(restaurantId: string, origin: string): Promise<WaitlistQr | null> {
  const { data, error } = await createAdminClient().rpc("waitlist_key_v1", {
    p_restaurant: restaurantId, p_at: new Date().toISOString(),
  });
  if (error) throw new Error(`Could not read the waitlist's QR: ${error.message}`);
  if (!data) return null;
  const key = data as { mode: WaitlistQr["mode"]; key: string; expires_at: string | null };
  const url = `${origin}/r/${restaurantId}/waitlist?k=${key.key}`;
  return { url, svg: await qrSvg(url), mode: key.mode, expiresAt: key.expires_at };
}

export async function readWaitlistBoard(restaurantId: string): Promise<WaitlistBoard> {
  const { data, error } = await createAdminClient().rpc("waitlist_board_v1", { p_restaurant: restaurantId });
  if (error || !data) throw new Error(`Could not read the waitlist: ${error?.message ?? "no answer"}`);
  return data as WaitlistBoard;
}

/** This phone's own place, or null when it has none. */
export async function readWaitlistPlace(restaurantId: string, hash: string | null): Promise<WaitlistPlace | null> {
  if (!hash) return null;
  const { data, error } = await createAdminClient().rpc("read_waitlist_phone_v1", { p_restaurant: restaurantId, p_hash: hash });
  if (error) throw new Error(`Could not read the phone's place: ${error.message}`);
  if (!data) return null;
  const place = data as Omit<WaitlistPlace, "tableLabel" | "tableUrl"> & { table_id: string | null; table_label: string | null };
  return {
    status: place.status, name: place.name, party: place.party, ahead: place.ahead, tableLabel: place.table_label,
    tableUrl: place.status === "seated" && place.table_id ? `/r/${restaurantId}/t/${place.table_id}` : null,
  };
}
