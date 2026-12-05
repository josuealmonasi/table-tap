import type { MenuRecipe } from "./menu-recipe";

/**
 * One product's recipe editor, read through GET /api/costs/recipe (backlog
 * 118). Null when the server refuses it — not this restaurant's product, a
 * plan without Costs, a login that cannot open Costos. Throws when the network
 * fails, so the dialog can say it could not load rather than "not found".
 */
export async function openMenuRecipe(itemId: string): Promise<MenuRecipe | null> {
  const res = await fetch(`/api/costs/recipe?item=${encodeURIComponent(itemId)}`, { cache: "no-store" });
  if (!res.ok) return null;
  return await res.json() as MenuRecipe;
}
