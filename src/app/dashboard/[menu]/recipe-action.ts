"use server";

import { actingManagerWithRestaurant } from "@/lib/api-guard";
import { uuidOf } from "@/lib/costs/guard";
import type { CostedItem } from "@/lib/costs/margins";
import { readCostsFees } from "@/lib/costs/read-fees";
import type { Ingredient, RecipeLine } from "@/lib/costs/recipe-cost";
import { COST_WINDOW_DAYS } from "@/lib/costs/server";
import { everyRow } from "@/lib/paged";
import { can } from "@/lib/plan";
import { getPlan } from "@/lib/plan-server";
import { createAdminClient } from "@/lib/supabase/admin";

export async function openMenuRecipe(itemId: string) {
  if (!uuidOf(itemId)) return null;
  const member = await actingManagerWithRestaurant();
  if (!member) return null;
  const restaurantId = member.actor.restaurantId;
  const plan = await getPlan(restaurantId);
  if (!plan || !can(plan.limits, "costs")) return null;

  const db = createAdminClient();
  const { data: item, error } = await db.from("menu_items")
    .select("id, name, emoji, price, discount_pct, modifiers, is_addon")
    .eq("restaurant_id", restaurantId).eq("id", itemId).eq("is_addon", false).maybeSingle();
  if (error) throw error;
  if (!item) return null;

  const { data: restaurant, error: settingsError } = await db.from("restaurants")
    .select("currency, tax_pct, terminal_fee_pct, timezone").eq("id", restaurantId).single();
  if (settingsError) throw settingsError;
  const now = new Date();
  const since = new Date(now.getTime() - COST_WINDOW_DAYS * 86_400_000).toISOString();
  const [ingredients, recipes, { fees }] = await Promise.all([
    everyRow<Pick<Ingredient, "id" | "name" | "unit" | "unit_cost" | "currency">>((a, b) => db.from("ingredients")
      .select("id, name, unit, unit_cost, currency").eq("restaurant_id", restaurantId)
      .is("archived_at", null).order("id").range(a, b), "the ingredients"),
    everyRow<RecipeLine>((a, b) => db.from("recipe_lines")
      .select("item_id, ingredient_id, quantity, mod_label, mod_option").eq("restaurant_id", restaurantId)
      .eq("item_id", itemId).order("id").range(a, b), "the recipe"),
    readCostsFees(db, restaurantId, restaurant, since, now.toISOString()),
  ]);

  const product: CostedItem = {
    ...item, price: Number(item.price), discount_pct: Number(item.discount_pct) || 0, modifiers: item.modifiers ?? [],
  };
  return {
    product,
    ingredients: ingredients.sort((a, b) => a.name.localeCompare(b.name)),
    recipes: recipes.map(line => ({ ...line, quantity: Number(line.quantity) })),
    feeRate: fees.rate,
    taxPct: Number(restaurant.tax_pct) || 0,
    currency: restaurant.currency,
  };
}
