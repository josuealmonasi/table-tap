import type { createAdminClient } from "@/lib/supabase/admin";
import { DEFAULT_TIME_ZONE, openMenuIds, type MenuOpenState } from "@/lib/open-menus";
import { tierIncludes } from "@/lib/plan-server";

/**
 * Whether any menu is serving now, and whether a dish belongs to one.
 *
 * A menu switched off — or outside its opening hours — stops being orderable,
 * not just invisible. Without this a page left open through closing time could
 * still check out, and so could a hand-made request.
 */
export async function orderableNow(
  supabase: ReturnType<typeof createAdminClient>,
  restaurantId: string,
): Promise<{ closedNow: boolean; onOpenMenu: (menuId: string | null) => boolean; catalogRevision: string }> {
  // Read the revision before any of the menu, item or promotion data it covers.
  const { data: restaurant, error } = await supabase.from("restaurants")
    .select("timezone, order_catalog_revisions(revision)").eq("id", restaurantId)
    .single<{ timezone: string | null; order_catalog_revisions: { revision: string } | null }>();
  if (error) throw new Error(`Could not read order catalog: ${error.message}`);
  const menusRes = await supabase.from("menus").select("id, active, schedule").eq("restaurant_id", restaurantId);
  const { ids: openIds, closedNow } = openMenuIds(
    (menusRes.data as MenuOpenState[] | null) ?? [],
    restaurant?.timezone ?? DEFAULT_TIME_ZONE,
    { schedules: await tierIncludes(restaurantId, "menuSchedules") },
  );
  /** Extras have their own menu too; an open parent cannot open a closed extra. */
  const onOpenMenu = (menuId: string | null): boolean =>
    menuId !== null && openIds.includes(menuId);
  return { closedNow, onOpenMenu, catalogRevision: restaurant?.order_catalog_revisions?.revision ?? "initial" };
}
