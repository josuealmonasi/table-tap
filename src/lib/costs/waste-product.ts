import { createAdminClient } from "@/lib/supabase/admin";
import { everyRow, everyRowIn } from "@/lib/paged";
import { verifyModifiers } from "@/lib/modifiers";
import type { Modifier, OrderExtra } from "@/lib/types";
import { uuidOf } from "./guard";
import type { Choices } from "./recipe-cost";

export interface WasteProduct {
  choices: { mods: Choices; extras: OrderExtra[] };
}
interface Product { id: string; name: string; emoji: string; price: number; modifiers: Modifier[] }

/** Verify the plate that was made, including its choices and linked extras. */
export async function wasteProduct(restaurant: string, item: string, mods: unknown, extras: unknown): Promise<
  { value: WasteProduct } | { refusal: "missing" | "choices" }
> {
  const db = createAdminClient();
  const { data: product, error } = await db.from("menu_items").select("id, name, emoji, price, modifiers")
    .eq("id", item).eq("restaurant_id", restaurant).eq("is_addon", false).maybeSingle();
  if (error) throw new Error("Could not read the wasted product");
  if (!product) return { refusal: "missing" };
  const verified = verifyModifiers(product.modifiers ?? [], mods);
  const requested = extras ?? [];
  if (!verified.ok || !Array.isArray(requested) || requested.some(id => !uuidOf(id))) return { refusal: "choices" };
  const ids = requested as string[];
  if (ids.length > 100 || new Set(ids).size !== ids.length) return { refusal: "choices" };
  const links = await everyRow<{ addon_id: string }>((a, b) => db.from("item_addons").select("addon_id")
    .eq("product_id", item).order("addon_id").range(a, b), "the product's extras");
  if (ids.some(id => !links.some(link => link.addon_id === id))) return { refusal: "choices" };
  const addons = await everyRowIn<Product>(ids, (slice, a, b) => db.from("menu_items").select("id, name, emoji, price, modifiers")
    .eq("restaurant_id", restaurant).eq("is_addon", true).in("id", slice).order("id").range(a, b), "the wasted extras");
  if (ids.some(id => !addons.some(addon => addon.id === id))) return { refusal: "choices" };
  const choices = { mods: verified.mods ?? {}, extras: addons.map(a => ({
    id: a.id, name: a.name, emoji: a.emoji ?? "", price: Number(a.price),
  })) };
  return { value: { choices } };
}
