import type { createAdminClient } from "@/lib/supabase/admin";
import type { PosSaleBody } from "@/lib/pos-sale";

/** A shift a manager may record a held cash sale in. */
export interface HeldShiftOption { id: string; opened_at: string; closed_at: string | null; currency: string }

/**
 * Why `record_offline_sale` would answer `shift_mismatch` for this shift, or
 * null when it takes it: the shift's currency must be the sale's, and a closed
 * shift must contain the confirmed time (sweep-live 11).
 */
export function heldShiftMisfit(shift: HeldShiftOption, currency: string, at: string): "currency" | "window" | null {
  if (shift.currency !== currency) return "currency";
  if (!shift.closed_at) return null;
  const t = Date.parse(at);
  if (!Number.isFinite(t) || t < Date.parse(shift.opened_at) || t > Date.parse(shift.closed_at)) return "window";
  return null;
}

/** The shift to start on: the till's own if it fits, else the open one if it fits. */
export function defaultHeldShift(shifts: HeldShiftChoice | null, currency: string, at: string): string | null {
  const options = [shifts?.taken?.closed_at ? shifts.taken : null, shifts?.open ?? null];
  return options.find(o => o && heldShiftMisfit(o, currency, at) === null)?.id ?? null;
}

/**
 * The shifts a manager chooses between when approving a held cash sale that
 * names the shift its till had open (bl39 finding 2): that shift, and the one
 * open now. Null for a receipt that names none — card sales, and cash sales
 * from older tills, which keep their device time.
 */
export interface HeldShiftChoice { taken: HeldShiftOption | null; open: HeldShiftOption | null }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function heldShiftChoice(db: ReturnType<typeof createAdminClient>, restaurantId: string, body: PosSaleBody): Promise<HeldShiftChoice | null> {
  if (body.method !== "cash" || body.cashShiftId == null) return null;
  const claimed = typeof body.cashShiftId === "string" && UUID.test(body.cashShiftId) ? body.cashShiftId : null;
  const shifts = () => db.from("cash_shifts").select("id, opened_at, closed_at, currency").eq("restaurant_id", restaurantId);
  const [taken, open] = await Promise.all([
    claimed ? shifts().eq("id", claimed).maybeSingle() : Promise.resolve({ data: null, error: null }),
    shifts().is("closed_at", null).maybeSingle(),
  ]);
  if (taken.error || open.error) throw new Error("the held sale's shifts");
  return { taken: (taken.data as HeldShiftOption | null) ?? null, open: (open.data as HeldShiftOption | null) ?? null };
}
