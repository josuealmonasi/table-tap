// Randomized demo catalog for DEV seeding. Each test menu gets a random draw
// of dishes across a few sections plus a set of extras, with random "popular"
// flags, a few "unavailable" items, and random product↔extra links — so the
// dashboard and customer menu have realistic, varied data to work with. The
// content is in Spanish, like a Mexican restaurant's own menu; the recipes, the
// costs and the seeder's tag rules match these names, so rename them together.

import { menuPrice } from "./demo-prices.mjs";

/** Dish pool (grouped by section). populateMenu() samples from this. */
const DISHES = [
  // Starters
  {
    c: "Entradas",
    name: "Edamames",
    price: 5.0,
    emoji: "🫛",
    desc: "Vaina de soya al vapor con sal de mar",
  },
  {
    c: "Entradas",
    name: "Rollos primavera",
    price: 6.5,
    emoji: "🥢",
    desc: "Crujientes, de verduras, con salsa agridulce",
  },
  {
    c: "Entradas",
    name: "Gyozas",
    price: 7.0,
    emoji: "🥟",
    desc: "Empanaditas japonesas de cerdo a la plancha",
  },
  {
    c: "Entradas",
    name: "Bruschetta",
    price: 6.0,
    emoji: "🍅",
    desc: "Pan de masa madre, jitomate y albahaca",
  },
  {
    c: "Entradas",
    name: "Pan de ajo",
    price: 4.5,
    emoji: "🧄",
    desc: "Calientito, con mantequilla y hierbas",
  },
  {
    c: "Entradas",
    name: "Alitas de pollo",
    price: 8.5,
    emoji: "🍗",
    desc: "Seis piezas con salsa picante de la casa",
  },
  {
    c: "Entradas",
    name: "Nachos con todo",
    price: 8.0,
    emoji: "🧀",
    desc: "Queso, jalapeños y salsa",
  },
  {
    c: "Entradas",
    name: "Calamares fritos",
    price: 9.0,
    emoji: "🦑",
    desc: "Crujientes, con alioli de limón",
  },
  {
    c: "Entradas",
    name: "Sopa del día",
    price: 5.5,
    emoji: "🍲",
    desc: "Pregunta a tu mesero",
  },
  // Mains
  {
    c: "Platos fuertes",
    name: "Pizza margarita",
    price: 11.0,
    emoji: "🍕",
    desc: "Jitomate, mozzarella y albahaca",
  },
  {
    c: "Platos fuertes",
    name: "Hamburguesa con queso",
    price: 12.5,
    emoji: "🍔",
    desc: "Res, queso cheddar, pepinillos y papas",
  },
  {
    c: "Platos fuertes",
    name: "Ramen tonkotsu",
    price: 13.0,
    emoji: "🍜",
    desc: "Caldo de cerdo, huevo y chashu",
  },
  {
    c: "Platos fuertes",
    name: "Pad thai",
    price: 11.5,
    emoji: "🍤",
    desc: "Fideos de arroz, cacahuate y limón",
  },
  {
    c: "Platos fuertes",
    name: "Salmón a la parrilla",
    price: 16.0,
    emoji: "🐟",
    desc: "Verduras de temporada y mantequilla de limón",
  },
  {
    c: "Platos fuertes",
    name: "Rib eye",
    price: 22.0,
    emoji: "🥩",
    desc: "300 g, con chimichurri y papas",
  },
  {
    c: "Platos fuertes",
    name: "Curry de pollo",
    price: 12.0,
    emoji: "🍛",
    desc: "Leche de coco y arroz jazmín",
  },
  {
    c: "Platos fuertes",
    name: "Pescado con papas",
    price: 13.5,
    emoji: "🍟",
    desc: "Pescado capeado en cerveza y puré de chícharo",
  },
  {
    c: "Platos fuertes",
    name: "Espagueti a la carbonara",
    price: 12.0,
    emoji: "🍝",
    desc: "Panceta, huevo y queso pecorino",
  },
  {
    c: "Platos fuertes",
    name: "Tacos de res",
    price: 10.5,
    emoji: "🌮",
    desc: "Tres piezas, salsa verde y limón",
  },
  {
    c: "Platos fuertes",
    name: "Bowl vegetariano",
    price: 11.0,
    emoji: "🥗",
    desc: "Granos, verduras asadas y tahini",
  },
  {
    c: "Platos fuertes",
    name: "Curry katsu",
    price: 12.5,
    emoji: "🍱",
    desc: "Pollo empanizado con salsa de curry",
  },
  // Sides
  { c: "Guarniciones", name: "Papas a la francesa", price: 4.0, emoji: "🍟", desc: "Crujientes, con sal de mar" },
  { c: "Guarniciones", name: "Aros de cebolla", price: 4.5, emoji: "🧅", desc: "Capeados en cerveza" },
  {
    c: "Guarniciones",
    name: "Ensalada verde",
    price: 4.0,
    emoji: "🥗",
    desc: "Hojas mixtas y vinagreta",
  },
  {
    c: "Guarniciones",
    name: "Puré de papa",
    price: 4.5,
    emoji: "🥔",
    desc: "Cremoso, con mantequilla",
  },
  { c: "Guarniciones", name: "Arroz al vapor", price: 3.0, emoji: "🍚", desc: "Arroz jazmín" },
  { c: "Guarniciones", name: "Col cremosa", price: 3.5, emoji: "🥬", desc: "Hecha en casa" },
  // Desserts
  { c: "Postres", name: "Pay de queso", price: 6.5, emoji: "🍰", desc: "Estilo Nueva York" },
  {
    c: "Postres",
    name: "Volcán de chocolate",
    price: 7.0,
    emoji: "🍫",
    desc: "Centro fundido y helado de vainilla",
  },
  {
    c: "Postres",
    name: "Tiramisú de matcha",
    price: 7.5,
    emoji: "🍵",
    desc: "Con un toque de té verde",
  },
  {
    c: "Postres",
    name: "Helado mochi",
    price: 5.5,
    emoji: "🍡",
    desc: "Tres piezas",
  },
  { c: "Postres", name: "Pay de manzana", price: 6.0, emoji: "🥧", desc: "Calientito, con canela" },
  // Drinks
  {
    c: "Bebidas",
    name: "Latte helado",
    price: 4.5,
    emoji: "🧋",
    desc: "Doble carga; pídelo con leche de avena",
  },
  { c: "Bebidas", name: "Té verde", price: 3.0, emoji: "🍵", desc: "Sencha" },
  { c: "Bebidas", name: "Limonada fresca", price: 4.0, emoji: "🍋", desc: "Hecha en casa" },
  { c: "Bebidas", name: "Cerveza artesanal", price: 6.0, emoji: "🍺", desc: "IPA local" },
  { c: "Bebidas", name: "Vino tinto de la casa", price: 7.0, emoji: "🍷", desc: "Copa de 175 ml" },
  { c: "Bebidas", name: "Agua mineral", price: 2.5, emoji: "💧", desc: "330 ml" },
];

/** Extra (add-on) pool. */
const EXTRAS = [
  { name: "Queso extra", price: 1.5, emoji: "🧀" },
  { name: "Tocino", price: 2.0, emoji: "🥓" },
  { name: "Aguacate", price: 2.0, emoji: "🥑" },
  { name: "Huevo estrellado", price: 1.5, emoji: "🍳" },
  { name: "Salsa extra", price: 0.8, emoji: "🥫" },
  { name: "Champiñones salteados", price: 1.8, emoji: "🍄" },
  { name: "Jalapeños", price: 1.0, emoji: "🌶️" },
  { name: "Cebolla caramelizada", price: 1.2, emoji: "🧅" },
  { name: "Pepinillos", price: 0.8, emoji: "🥒" },
  { name: "Carga extra de café", price: 1.0, emoji: "☕" },
  { name: "Crema batida", price: 1.0, emoji: "🍦" },
  { name: "Leche de avena", price: 0.7, emoji: "🥛" },
  { name: "Aceite de trufa", price: 2.5, emoji: "🫒" },
  { name: "Kimchi", price: 1.5, emoji: "🥬" },
  { name: "Guacamole", price: 2.2, emoji: "🥑" },
  { name: "Crema ácida", price: 1.0, emoji: "🥛" },
];

const SECTION_ORDER = ["Entradas", "Platos fuertes", "Guarniciones", "Postres", "Bebidas"];
const PRODUCTS_PER_MENU = 22;
const EXTRAS_PER_MENU = 12;

export const randInt = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;
export function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
export const sample = (arr, n) => shuffle(arr).slice(0, n);

/** insert ... values (…),(…) with positional params; optional RETURNING. */
export async function bulkInsert(pg, table, columns, rows, returning = "") {
  if (!rows.length) return [];
  const params = [];
  const tuples = rows.map(
    row =>
      `(${row
        .map(v => {
          params.push(v);
          return `$${params.length}`;
        })
        .join(",")})`,
  );
  const sql = `insert into ${table} (${columns.join(",")}) values ${tuples.join(",")}${returning ? ` returning ${returning}` : ""}`;
  const { rows: out } = await pg.query(sql, params);
  return out;
}

/**
 * Fills one menu with a randomized catalog: ~22 dishes across their sections,
 * ~12 extras, ~30% marked popular, ~12% unavailable, and each dish linked to a
 * random 0–4 of the menu's extras. Idempotent: a menu already holding ≥20
 * products is left untouched, so re-running `db:seed` won't pile up duplicates.
 *
 * @param {import("pg").Client} pg
 * @param {string} restaurantId
 * @param {string} menuId
 */
export async function populateMenu(pg, restaurantId, menuId) {
  const {
    rows: [{ count }],
  } = await pg.query(
    "select count(*)::int as count from menu_items where menu_id = $1 and not is_addon",
    [menuId],
  );
  if (count >= 20) return { skipped: true };

  // Clean slate for this menu (handles a partial earlier seed).
  await pg.query("delete from menu_items where menu_id = $1", [menuId]);
  await pg.query("delete from categories where menu_id = $1", [menuId]);

  const dishes = sample(DISHES, PRODUCTS_PER_MENU);
  const extras = sample(EXTRAS, EXTRAS_PER_MENU);

  // Sections actually used, in a sensible order.
  const usedSections = SECTION_ORDER.filter(s => dishes.some(d => d.c === s));
  // Drinks are made at the bar, so the board offers its stations and every
  // gate sees the bar's view as well as the kitchen's.
  const catRows = await bulkInsert(
    pg,
    "categories",
    ["restaurant_id", "menu_id", "name", "sort_order", "station"],
    usedSections.map((name, i) => [restaurantId, menuId, name, i, name === "Bebidas" ? "bar" : "kitchen"]),
    "id, name",
  );
  const catId = Object.fromEntries(catRows.map(r => [r.name, r.id]));

  // Extras (add-on items).
  const itemCols = [
    "restaurant_id",
    "menu_id",
    "category_id",
    "name",
    "description",
    "price",
    "emoji",
    "popular",
    "available",
    "is_addon",
    "sort_order",
  ];
  const addonRows = await bulkInsert(
    pg,
    "menu_items",
    itemCols,
    extras.map((e, i) => [
      restaurantId,
      menuId,
      null,
      e.name,
      null,
      menuPrice(e.price),
      e.emoji,
      false,
      true,
      true,
      i,
    ]),
    "id",
  );
  const addonIds = addonRows.map(r => r.id);

  // Products (RETURNING order matches VALUES order in a single INSERT).
  const sortByCat = {};
  const productRows = await bulkInsert(
    pg,
    "menu_items",
    itemCols,
    dishes.map(d => {
      const sort = (sortByCat[d.c] = (sortByCat[d.c] ?? 0) + 1);
      const popular = Math.random() < 0.3;
      const available = Math.random() > 0.12;
      return [
        restaurantId,
        menuId,
        catId[d.c],
        d.name,
        d.desc,
        menuPrice(d.price),
        d.emoji,
        popular,
        available,
        false,
        sort,
      ];
    }),
    "id",
  );

  // Link each product to a random 0–4 of the menu's extras.
  const links = [];
  for (const p of productRows) {
    sample(addonIds, randInt(0, 4)).forEach((addonId, i) =>
      links.push([p.id, addonId, i]),
    );
  }
  await bulkInsert(pg, "item_addons", ["product_id", "addon_id", "sort_order"], links);

  return { products: productRows.length, extras: addonIds.length, links: links.length };
}
