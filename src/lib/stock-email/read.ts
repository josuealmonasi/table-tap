import "server-only";

import { USE_WINDOW_DAYS, readStock } from "@/lib/costs/stock-server";
import { OVERBOUGHT_REASONS, PRODUCT_ONLY_REASONS } from "@/lib/costs/usage";
import { everyRow } from "@/lib/paged";
import { can, type PlanLimits } from "@/lib/plan";
import { stockDemand } from "@/lib/stock";
import type { createAdminClient } from "@/lib/supabase/admin";
import type { OrderLineItem } from "@/lib/types";
import type { StockItem } from "./projection";
import type { StockEmailSettings } from "./settings";

// A returned plate was already counted by its sale.
const NOT_NEEDED = [...OVERBOUGHT_REASONS, ...PRODUCT_ONLY_REASONS];

type Db = ReturnType<typeof createAdminClient>;

export async function readStockEmail(
  db: Db, restaurantId: string, threshold: number, limits: PlanLimits, settings: Required<StockEmailSettings>, now: Date,
): Promise<{ products: StockItem[]; ingredients: StockItem[] }> {
  const lowOnly = settings.scope === "low";
  const [products, ingredients] = await Promise.all([
    settings.products && can(limits, "inventory") ? readProducts(db, restaurantId, lowOnly ? threshold : null, now) : [],
    settings.ingredients && can(limits, "costs") ? readIngredients(db, restaurantId, lowOnly, now) : [],
  ]);
  return { products, ingredients };
}

async function readProducts(db: Db, restaurantId: string, threshold: number | null, now: Date): Promise<StockItem[]> {
  const tracked = await everyRow<{ id: string; name: string; stock: number }>((a, b) => {
    const query = db.from("menu_items").select("id, name, stock").eq("restaurant_id", restaurantId).not("stock", "is", null);
    return (threshold === null ? query : query.lte("stock", threshold)).order("id").range(a, b);
  }, "tracked products");
  if (!tracked.length) return [];

  const until = now.toISOString();
  const since = new Date(now.getTime() - USE_WINDOW_DAYS * 86_400_000).toISOString();
  const [orders, waste] = await Promise.all([
    everyRow<{ items: OrderLineItem[] }>((a, b) => db.from("orders").select("items").eq("restaurant_id", restaurantId)
      .eq("paid", true).neq("status", "cancelled").gte("created_at", since).lte("created_at", until)
      .order("id").range(a, b), "orders for product usage"),
    everyRow<{ item_id: string; quantity: number }>((a, b) => db.from("waste_entries").select("item_id, quantity")
      .eq("restaurant_id", restaurantId).not("item_id", "is", null)
      .not("reason", "in", `(${NOT_NEEDED.join(",")})`).gte("created_at", since).lte("created_at", until)
      .order("id").range(a, b), "waste for product usage"),
  ]);

  const used = new Map(tracked.map(item => [item.id, 0]));
  const addUse = (id: string, quantity: number) => {
    const previous = used.get(id);
    if (previous !== undefined) used.set(id, previous + quantity);
  };
  for (const order of orders) {
    for (const { itemId, qty } of stockDemand(order.items ?? [])) addUse(itemId, qty);
  }
  for (const entry of waste) addUse(entry.item_id, Number(entry.quantity));
  return tracked.map(item => ({ name: item.name, unit: "pza", onHand: item.stock, usedLast14Days: used.get(item.id) ?? 0 }));
}

async function readIngredients(db: Db, restaurantId: string, lowOnly: boolean, now: Date): Promise<StockItem[]> {
  const stock = await readStock(restaurantId, now, db);
  const low = new Set(stock.suggestions.map(row => row.ingredientId));
  return stock.ingredients.filter(item => !lowOnly || low.has(item.id)).map(item => ({
    name: item.name, unit: item.unit, onHand: stock.onHand[item.id] ?? null, usedLast14Days: stock.recent[item.id] ?? 0,
  }));
}
