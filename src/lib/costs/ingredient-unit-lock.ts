import { createAdminClient } from "@/lib/supabase/admin";

interface UnitLockRow {
  recipe_lines: unknown[];
  ingredient_counts: unknown[];
  ingredient_purchases: unknown[];
  waste_entries: unknown[];
  ingredient_prices: { previous_cost: number | null }[];
  restaurant: { movements: unknown[] } | null;
}

/** One bounded read for the dialog. The write RPC checks again under lock. */
export async function readIngredientUnitLocked(restaurantId: string, id: string) {
  const { data, error } = await createAdminClient().from("ingredients")
    .select(`
      recipe_lines(id),
      ingredient_counts(id),
      ingredient_purchases(id),
      waste_entries(id),
      ingredient_prices(previous_cost),
      restaurant:restaurants(movements:ingredient_movements(id))
    `)
    .eq("id", id).eq("restaurant_id", restaurantId).is("archived_at", null)
    // The movements book intentionally has no FK to the ingredient.
    .eq("restaurant.movements.ingredient_id", id)
    .limit(1, { referencedTable: "restaurant.movements" })
    .limit(1, { referencedTable: "recipe_lines" })
    .limit(1, { referencedTable: "ingredient_counts" })
    .limit(1, { referencedTable: "ingredient_purchases" })
    .limit(1, { referencedTable: "waste_entries" })
    .limit(2, { referencedTable: "ingredient_prices" })
    .maybeSingle()
    .overrideTypes<UnitLockRow, { merge: false }>();
  if (!data || error) return { unitLocked: null, error };
  return {
    unitLocked: Boolean(data.recipe_lines.length || data.ingredient_counts.length
      || data.ingredient_purchases.length || data.waste_entries.length
      || data.restaurant?.movements.length || data.ingredient_prices.length > 1
      || data.ingredient_prices.some(price => price.previous_cost !== null)),
    error: null,
  };
}
