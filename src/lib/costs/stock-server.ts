import { createAdminClient } from "@/lib/supabase/admin";
import { everyRow } from "@/lib/paged";
import type { Ingredient } from "./recipe-cost";
import { OVERBOUGHT_REASONS, WASTE_REASONS, type WasteEntry, type WasteReason } from "./usage";
import { expectedOnHand, purchaseList, type IngredientMovement, type LastCount, type Suggestion } from "./stock";

/** How far back what a day takes is averaged. */
export const USE_WINDOW_DAYS = 14;
/** How far back waste and purchases are listed. */
export const BOOK_WINDOW_DAYS = 30;
/** Ids go in the address of the request, which has a length limit. */
const IDS_PER_READ = 100;
export type StockIngredient = Ingredient & { lead_days: number };

export interface CountRecord extends LastCount {
  expected: number | null;
  counted_by: string;
}

export interface PurchaseRecord {
  id: string;
  ingredient_id: string;
  quantity: number;
  total: number;
  recorded_by: string;
  created_at: string;
  /** The currency it was paid in. */
  currency: string;
}

export interface StockView {
  ingredients: StockIngredient[];
  /** What the shelf should hold now, per ingredient id; null when never counted. */
  onHand: Record<string, number | null>;
  lastCounts: Record<string, CountRecord>;
  suggestions: Suggestion[];
  /** What the recent window needed, by ingredient id: all that was used, less what spoiled or went unsold. */
  recent: Record<string, number>;
  coverDays: number;
  waste: WasteEntry[];
  wasteByReason: Record<WasteReason, number>;
  purchases: PurchaseRecord[];
}

const daysAgo = (now: Date, days: number) => new Date(now.getTime() - days * 86_400_000).toISOString();

/**
 * Everything the waste, stock and purchases tabs show, for one restaurant.
 * Read with the secret key and scoped to the restaurant on every read; what
 * the shelf should hold is worked out from each ingredient's last count, so
 * the reads reach back to the oldest of those. Movements include every dish
 * made, whether or not it has been paid for.
 */
export async function readStock(restaurantId: string, now = new Date(), db = createAdminClient()): Promise<StockView> {
  const scoped = <T>(table: string, columns: string, what: string, since?: string, order = "id") =>
    everyRow<T>((a, b) => {
      let q = db.from(table).select(columns).eq("restaurant_id", restaurantId);
      if (since) q = q.gte("created_at", since);
      return q.order(order, { ascending: order === "id" }).order("id").range(a, b) as unknown as PromiseLike<{ data: T[] | null; error: { message: string } | null }>;
    }, what);

  const [restaurant, ingredients, counts] = await Promise.all([
    db.from("restaurants").select("purchase_cover_days, currency").eq("id", restaurantId).single(),
    everyRow<StockIngredient>((a, b) => db.from("ingredients")
      .select("id, name, unit, pack_size, pack_price, unit_cost, supplier, lead_days, currency")
      .eq("restaurant_id", restaurantId).is("archived_at", null).order("id").range(a, b), "the ingredients"),
    everyRow<CountRecord>((a, b) => db.from("ingredient_counts")
      .select("ingredient_id, counted, expected, counted_by, created_at, movement_cutoff")
      .eq("restaurant_id", restaurantId).order("movement_cutoff", { ascending: false, nullsFirst: false })
      .order("created_at", { ascending: false }).order("id", { ascending: false }).range(a, b), "the counts"),
  ]);
  if (restaurant.error || !restaurant.data) throw new Error(`Could not read the restaurant: ${restaurant.error?.message}`);

  // Newest first, so the first seen for each ingredient is its last count.
  const lastCounts = new Map<string, CountRecord>();
  for (const c of counts) if (!lastCounts.has(c.ingredient_id)) lastCounts.set(c.ingredient_id, { ...c, counted: Number(c.counted) });
  const oldestCount = [...lastCounts.values()].map(c => c.created_at).sort()[0];
  const since = [oldestCount, daysAgo(now, BOOK_WINDOW_DAYS)].filter(Boolean).sort()[0];

  const cutoffs = [...lastCounts.values()].map(c => BigInt(c.movement_cutoff ?? 0));
  const oldestCutoff = cutoffs.reduce<bigint | null>((min, c) => min === null || c < min ? c : min, null);
  const [purchases, waste, movements] = await Promise.all([
    scoped<PurchaseRecord>("ingredient_purchases", "id, ingredient_id, quantity, total, recorded_by, created_at, currency", "the purchases", since),
    scoped<WasteEntry>("waste_entries", "id, ingredient_id, item_id, name, quantity, reason, note, cost, recorded_by, created_at, currency", "the waste", since),
    everyRow<IngredientMovement>((a, b) => {
      let q = db.from("ingredient_movements").select("id, ingredient_id, quantity, kind, created_at, count_position").eq("restaurant_id", restaurantId);
      // An older transaction can commit after a count. Its serial id, rather
      // than its start time, decides which side of the count it belongs to.
      q = oldestCutoff === null ? q.gte("created_at", since) : q.or(`id.gt.${oldestCutoff},created_at.gte.${since}`);
      return q.order("id").range(a, b);
    }, "the ingredient movements"),
  ]);

  const typed = ingredients.map(i => ({
    ...i, pack_size: Number(i.pack_size), pack_price: Number(i.pack_price), unit_cost: Number(i.unit_cost), lead_days: Number(i.lead_days),
  }));
  const expected = expectedOnHand(typed.map(i => i.id), lastCounts, movements);

  const recentSince = daysAgo(now, USE_WINDOW_DAYS);
  const recent = new Map<string, number>();
  for (const m of movements) if (m.kind !== "purchase" && m.created_at >= recentSince) {
    recent.set(m.ingredient_id, (recent.get(m.ingredient_id) ?? 0) - Number(m.quantity));
  }
  // What spoiled or went unsold left the shelf, so it stays in `expected`, but
  // it is not a reason to buy more: take back exactly what those records used.
  const overbought = waste.filter(w => w.created_at >= recentSince && OVERBOUGHT_REASONS.includes(w.reason)).map(w => w.id);
  const lost = new Map<string, number>();
  for (let n = 0; n < overbought.length; n += IDS_PER_READ) {
    const ids = overbought.slice(n, n + IDS_PER_READ);
    const taken = await everyRow<{ usage: Record<string, number> }>((a, b) => db.from("ingredient_consumption")
      .select("usage").eq("restaurant_id", restaurantId).eq("source_kind", "waste").eq("active", true)
      .in("source_id", ids).order("source_id").range(a, b), "what the waste used");
    for (const { usage } of taken) for (const [id, quantity] of Object.entries(usage)) {
      lost.set(id, (lost.get(id) ?? 0) - Number(quantity));
      recent.set(id, (recent.get(id) ?? 0) + Number(quantity));
    }
  }
  const coverDays = Number(restaurant.data.purchase_cover_days) || 7;

  const bookSince = daysAgo(now, BOOK_WINDOW_DAYS);
  const listed = waste.filter(w => w.created_at >= bookSince).sort((a, b) => b.created_at.localeCompare(a.created_at));
  const wasteByReason = Object.fromEntries(WASTE_REASONS.map(r => [r, 0])) as Record<WasteReason, number>;
  // Only what was costed in today's currency adds up; older rows keep their own label.
  for (const w of listed) if (w.currency === restaurant.data.currency) wasteByReason[w.reason] += Number(w.cost ?? 0);

  return {
    ingredients: typed.sort((a, b) => a.name.localeCompare(b.name)),
    onHand: Object.fromEntries(expected),
    lastCounts: Object.fromEntries(lastCounts),
    recent: Object.fromEntries(recent),
    suggestions: purchaseList(typed, expected, recent, USE_WINDOW_DAYS, coverDays, lost),
    coverDays,
    waste: listed.slice(0, 100).map(w => ({ ...w, quantity: Number(w.quantity), cost: w.cost === null ? null : Number(w.cost) })),
    wasteByReason,
    purchases: purchases.filter(p => p.created_at >= bookSince).sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, 50)
      .map(p => ({ ...p, quantity: Number(p.quantity), total: Number(p.total) })),
  };
}
