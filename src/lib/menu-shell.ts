import { cache } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { publicMenuCacheEnabled, publicMenuShell } from "@/lib/public-menu-cache";
import { PUBLIC_RESTAURANT_COLUMNS } from "@/lib/public-menu-rows";
import { can, type PlanLimits } from "@/lib/plan";
import { createClient } from "@/lib/supabase/server";
import { getPlan } from "@/lib/plan-server";
import { activeProgramOf } from "@/lib/loyalty/server";
import type { Restaurant } from "@/lib/types";
import { unwrap } from "@/lib/unwrap";

export async function readMenuRestaurant(db: SupabaseClient, restaurantId: string): Promise<Restaurant | null> {
  const result = await db.from("restaurants").select(PUBLIC_RESTAURANT_COLUMNS)
    .eq("id", restaurantId).maybeSingle();
  return unwrap<Restaurant>(result, "restaurant");
}

export const dinerMenuRestaurant = cache(async (restaurantId: string) =>
  readMenuRestaurant(await createClient(), restaurantId));

const dinerProgram = cache(activeProgramOf);

/**
 * Just enough to draw the shell: does this restaurant show a cover?
 *
 * One indexed row, asked before the menu itself, so the skeleton can reserve
 * the right height. Without it the skeleton has no way to know — Next gives
 * `loading.tsx` no params — and the page jumped by the height of the photo
 * when the data landed.
 */
export async function loadCoverState(
  restaurantId: string,
): Promise<{ exists: boolean; cover: boolean }> {
  if (publicMenuCacheEnabled()) {
    const { restaurant } = await publicMenuShell(restaurantId);
    return { exists: Boolean(restaurant), cover: Boolean(restaurant?.cover_enabled && restaurant?.cover_url) };
  }
  const row = await dinerMenuRestaurant(restaurantId);
  return { exists: Boolean(row), cover: Boolean(row?.cover_enabled && row?.cover_url) };
}

/**
 * The program a menu offers, or null: the plan has the card, it is switched
 * on, and it has a reward to promise. Asked the way the card route asks, so
 * the menu never offers a card the route would then refuse to make.
 */
export async function offeredProgram(restaurantId: string, limits: PlanLimits | null) {
  const program = await dinerProgram(restaurantId, limits);
  return program?.reward ? program : null;
}

/**
 * Whether the menu will show its visit card row — asked before the menu
 * streams, so the skeleton holds the row's room instead of the list jumping
 * down 48px when it lands. The same question the menu asks, never a guess;
 * and a skeleton is not worth a failed page, so a fault answers "no row".
 */
export async function menuShowsLoyalty(restaurantId: string): Promise<boolean> {
  try {
    const plan = await getPlan(restaurantId);
    if (publicMenuCacheEnabled()) {
      const { program } = await publicMenuShell(restaurantId);
      return Boolean(plan && can(plan.limits, "loyalty") && program?.active && program.reward);
    }
    return (await offeredProgram(restaurantId, plan?.limits ?? null)) !== null;
  } catch {
    return false;
  }
}
