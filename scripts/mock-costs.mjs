// ============================================================================
// The demo's ingredients and recipes.
// Sales, waste and purchases fill ingredient_consumption and ingredient_movements
// through their triggers, just as they do for a restaurant.
//
// Enough for the costs screen to have something true to say: a café's drinks
// and a burger with their recipes, extras with theirs, a supplier's rise on the
// milk (so "prices that went up" has a product to name), and most of the menu
// left without a recipe — which is how a restaurant starts, and what the
// "sales with no recipe" warning is for. Prices are in the demo menu's scale.
// ============================================================================

import { FEED_DEMO, supplyPrice } from "./demo-prices.mjs";
import { MORE_INGREDIENTS, MORE_RECIPES } from "./mock-recipes.mjs";

const SUPPLIER = { coffee: "Tostadores del Sur", dairy: "Lácteos del Valle", pack: "Empaques y Desechables", market: "Mercado Central" };

// name, unit, pack size (in g/ml/pza), pack price, supplier
const INGREDIENTS = [
  ["Café en grano", "g", 1000, 18, SUPPLIER.coffee],
  ["Leche entera", "ml", 1000, 1.1, SUPPLIER.dairy],
  ["Leche de avena (litro)", "ml", 1000, 2.8, SUPPLIER.dairy],
  ["Vaso para llevar", "pza", 50, 6, SUPPLIER.pack],
  ["Tapa para vaso", "pza", 50, 2.5, SUPPLIER.pack],
  ["Hielo", "g", 5000, 1.5, SUPPLIER.market],
  ["Hojas de té verde", "g", 100, 4, SUPPLIER.market],
  ["Limón", "pza", 20, 1.6, SUPPLIER.market],
  ["Azúcar", "g", 1000, 1.2, SUPPLIER.market],
  ["Pan para hamburguesa", "pza", 8, 3.2, SUPPLIER.market],
  ["Carne molida de res", "g", 1000, 9, SUPPLIER.market],
  ["Queso cheddar", "g", 500, 4.5, SUPPLIER.dairy],
  ["Papa", "g", 1000, 1.4, SUPPLIER.market],
];

// product name → [ingredient, quantity]
const RECIPES = {
  "Latte helado": [["Café en grano", 18], ["Leche entera", 180], ["Hielo", 150], ["Vaso para llevar", 1], ["Tapa para vaso", 1]],
  "Té verde": [["Hojas de té verde", 3], ["Vaso para llevar", 1]],
  "Limonada fresca": [["Limón", 2], ["Azúcar", 25], ["Hielo", 150], ["Vaso para llevar", 1], ["Tapa para vaso", 1]],
  "Hamburguesa con queso": [["Pan para hamburguesa", 1], ["Carne molida de res", 150], ["Queso cheddar", 30]],
  "Papas a la francesa": [["Papa", 220]],
  // Extras are products too, with recipes of their own.
  "Leche de avena": [["Leche de avena (litro)", 60]],
  "Carga extra de café": [["Café en grano", 9]],
  "Queso extra": [["Queso cheddar", 20]],
};

export async function seedCosts(pg, rid) {
  const ids = new Map();
  // feed-demo prices the whole menu: every dish but two gets a recipe, and the
  // ingredients date from the restaurant's first week, two months back.
  const ingredients = FEED_DEMO ? [...INGREDIENTS, ...MORE_INGREDIENTS] : INGREDIENTS;
  const recipes = FEED_DEMO ? { ...MORE_RECIPES, ...RECIPES } : RECIPES;
  const since = FEED_DEMO ? 65 : 20;
  for (const [name, unit, size, price, supplier] of ingredients) {
    const { rows: [row] } = await pg.query(
      `insert into ingredients (restaurant_id, name, unit, pack_size, pack_price, supplier, updated_by, created_at)
       values ($1, $2, $3, $4, $5, $6, 'demo@tabletap.shop', now() - make_interval(days => $7)) returning id`,
      [rid, name, unit, size, supplyPrice(price), supplier, since],
    );
    ids.set(name, row.id);
  }
  // The price each was created with is history from twenty days ago; then the
  // dairy raised the milk last week.
  await pg.query(
    `update ingredient_prices set created_at = now() - make_interval(days => $2) where restaurant_id = $1`, [rid, since],
  );
  await pg.query(
    `update ingredients set pack_price = $2, updated_by = 'demo-manager@tabletap.shop' where id = $1`,
    [ids.get("Leche entera"), supplyPrice(1.3)],
  );
  await pg.query(
    `update ingredient_prices set created_at = now() - interval '6 days'
      where ingredient_id = $1 and previous_cost is not null`,
    [ids.get("Leche entera")],
  );

  const { rows: products } = await pg.query(
    `select id, name from menu_items where restaurant_id = $1 and name = any($2)`,
    [rid, Object.keys(recipes)],
  );
  const lines = products.flatMap(p => recipes[p.name].map(([ingredient, quantity]) => [p.id, ids.get(ingredient), quantity]));
  for (const [itemId, ingredientId, quantity] of lines) {
    await pg.query(
      `insert into recipe_lines (restaurant_id, item_id, ingredient_id, quantity) values ($1, $2, $3, $4)`,
      [rid, itemId, ingredientId, quantity],
    );
  }
  await seedStock(pg, rid, ids, products);
}

// The dairy and the market deliver in a day or two; the roaster takes five.
const LEAD_DAYS = { "Café en grano": 5, "Leche entera": 1, "Leche de avena (litro)": 1, "Vaso para llevar": 3, "Tapa para vaso": 3 };

/**
 * Two counts of the milk — the second short of what the books expected, so
 * the stock tab has a difference to show — one of the coffee, deliveries
 * since, and a month of waste for every reason, one of it a product with no
 * recipe (its cost unknown).
 */
async function seedStock(pg, rid, ids, products) {
  for (const [name, days] of Object.entries(LEAD_DAYS)) {
    await pg.query(`update ingredients set lead_days = $2 where id = $1`, [ids.get(name), days]);
  }
  const at = days => `now() - interval '${days} days'`;
  const count = async (name, counted, expected, days, who) => {
    const { rows: [row] } = await pg.query(
      `insert into ingredient_counts (restaurant_id, ingredient_id, counted, counted_by)
       values ($1, $2, $3, $4) returning id`, [rid, ids.get(name), counted, who],
    );
    // These are historical demo counts, before serial cutoffs existed. Keep
    // their dates and expected figures; a live insert always gets today's cutoff.
    await pg.query(
      `update ingredient_counts set created_at = ${at(days)}, expected = $2, movement_cutoff = null where id = $1`,
      [row.id, expected],
    );
  };
  await count("Leche entera", 12000, null, 10, "demo-manager@tabletap.shop");
  await count("Leche entera", 6100, 6500, 3, "demo-manager@tabletap.shop");
  await count("Café en grano", 2400, null, 3, "demo@tabletap.shop");

  const buy = (name, quantity, total, days) => pg.query(
    `insert into ingredient_purchases (restaurant_id, ingredient_id, quantity, total, recorded_by, created_at)
     values ($1, $2, $3, $4, 'demo-manager@tabletap.shop', ${at(days)})`,
    [rid, ids.get(name), quantity, total],
  );
  await buy("Leche entera", 12000, supplyPrice(15.6), 2);
  await buy("Vaso para llevar", 100, supplyPrice(12), 4);

  const dish = name => products.find(p => p.name === name)?.id ?? null;
  const { rows: [pie] } = await pg.query(
    `select id from menu_items where restaurant_id = $1 and name = 'Pay de manzana' limit 1`, [rid],
  );
  const waste = [
    [ids.get("Leche entera"), null, "Leche entera", 500, "spoiled", supplyPrice(0.65), "demo-kitchen@tabletap.shop", 8],
    [null, dish("Latte helado"), "Latte helado", 1, "mistake", supplyPrice(0.77), "demo-cashier@tabletap.shop", 2],
    [null, dish("Papas a la francesa"), "Papas a la francesa", 2, "unsold", supplyPrice(0.62), "demo-kitchen@tabletap.shop", 1],
    [ids.get("Limón"), null, "Limón", 3, "staff", supplyPrice(0.24), "demo-cashier@tabletap.shop", 4],
    [null, pie?.id ?? null, "Pay de manzana", 1, "unsold", null, "demo-kitchen@tabletap.shop", 1],
  ];
  for (const [ingredientId, itemId, name, quantity, reason, cost, who, days] of waste) {
    if (!ingredientId && !itemId) continue;
    await pg.query(
      `insert into waste_entries (restaurant_id, ingredient_id, item_id, name, quantity, reason, cost, recorded_by, created_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, ${at(days)})`,
      [rid, ingredientId, itemId, name, quantity, reason, cost, who],
    );
  }
}
