import { pickupIntake } from "@/lib/checkout/pickup";
import type { MenuSchedule } from "@/lib/menu-schedule";
import { createAdminClient } from "@/lib/supabase/admin";
import type { PickupOffer } from "@/lib/pickup-mode";
import { PICKUP_PREP_DEFAULT } from "@/lib/pickup-limits";

/**
 * What the restaurant's general link may offer for pickup right now, or null
 * when it may not. Asked of `pickup_intake_v1`, the same function checkout
 * asks before reserving anything, so the menu never offers a pickup the
 * checkout would refuse. Only `/r/[restaurantId]` asks: a table QR, found or
 * not, never offers pickup.
 *
 * A failed read hides the choice rather than taking the menu down; the
 * checkout asks again in any case.
 */
export async function loadPickupOffer(restaurantId: string): Promise<PickupOffer | null> {
  try {
    const db = createAdminClient();
    if (await pickupIntake(db, restaurantId)) return null;
    const { data, error } = await db.from("restaurant_pickup_settings")
      .select("prep_minutes, hours").eq("restaurant_id", restaurantId).maybeSingle();
    if (error || !data) return null;
    return { prepMinutes: Number(data.prep_minutes) || PICKUP_PREP_DEFAULT, hours: (data.hours as MenuSchedule | null) ?? null };
  } catch (error) {
    console.error("pickup offer read failed:", error instanceof Error ? error.message : error);
    return null;
  }
}
