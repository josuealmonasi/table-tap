// ============================================================================
// TableTap — presentation/demo data ("Demo Bistro")
//
// seedMock() builds ONE self-contained demo restaurant that looks like it has
// been open for two months: a rich menu, a named team, ~60 days of orders for
// Analytics and History, live orders on the board, open bills, sittings that
// opened and closed, cancelled debts with their reasons, promotions and
// coupons that were actually redeemed, dish ratings, requests waiting on a
// manager, and the activity log all of it would have produced.
//
// Everything lives under the "Demo Bistro" restaurant and the demo-* logins,
// so dropMock() removes exactly this and nothing else — the base seed
// (test1..5, Sakura) is safe.
//
// When the app grows a new table, add it here. `pnpm test demo-coverage`
// fails when a restaurant-scoped table has no demo data, which is the reminder.
//
// Reused by scripts/db.mjs for `pnpm db:mock` and `pnpm db:dropmock`.
// ============================================================================

import { randomBytes, randomUUID } from "node:crypto";
import { installSeed } from "./seeded-random.mjs";
import { isLentAccount } from "./lent-stripe-account.mjs";
import { createClient } from "@supabase/supabase-js";
import { populateMenu } from "./menu-catalog.mjs";
import { FEED_DEMO, PRICE_SCALE, menuPrice } from "./demo-prices.mjs";
import { TERMS_VERSION } from "./terms-version.mjs";
import { seedFacturas } from "./mock-facturas.mjs";
import { seedLoyalty } from "./mock-loyalty.mjs";
import { seedAccounts } from "./mock-accounts.mjs";
import { seedCosts } from "./mock-costs.mjs";
import { seedOffline, seedResolvedOffline } from "./mock-offline.mjs";
import { seedAllocations } from "./mock-allocations.mjs";
import { seedTerminal } from "./mock-terminal.mjs";
import { legacyTerminalTimes } from "./mock-terminal-times.mjs";
import { finalizeMockCashShift } from "./mock-cash-shift.mjs";
import { bulkInsert, randInt, sample, shuffle } from "./menu-catalog.mjs";
import { loginSecret } from "./login-secrets.mjs";
import { seedDailyShifts } from "./mock-history.mjs";
import { shareMockTips } from "./mock-tips.mjs";
import { resetDemoUser } from "./mock-logins.mjs";
import { DEMO_SUPPORT_EMAIL } from "./demo-support-login.mjs";

// Replayable when SEED is set (CI sets one); random otherwise.
installSeed();

// Every list a random choice is drawn from comes in a fixed order. A query with
// no ORDER BY returns rows as Postgres likes, so the same seeded draw picked a
// different dish each run (the stock-out dish moved between menus).
const STABLE_DISHES = `select mi.id, mi.name from menu_items mi
  left join menus m on m.id = mi.menu_id left join categories c on c.id = mi.category_id
  where mi.restaurant_id = $1 and not mi.is_addon
  order by m.sort_order, c.sort_order, mi.sort_order, mi.name`;

export const DEMO_RESTAURANT = "Demo Bistro";
// Read when the seeder runs, after its caller loaded the env file: production's
// demo logins can carry a password of their own (feed-demo).
export const demoPassword = () => loginSecret("DEMO_PASSWORD");
export const DEMO_OWNER = { email: "demo@tabletap.shop", name: "Diego Ramírez" };
export const DEMO_TEAM = [
  { email: "demo-manager@tabletap.shop", role: "manager", name: "María Torres" },
  { email: "demo-waiter@tabletap.shop", role: "waiter", name: "Andrés Molina" },
  { email: "demo-cashier@tabletap.shop", role: "cashier", name: "Carmen Ruiz" },
  { email: "demo-kitchen@tabletap.shop", role: "kitchen", name: "Carlos Vega" },
  // Support decides discounts and refunds up to the owner's limit (backlog 112–114).
  { email: DEMO_SUPPORT_EMAIL, role: "support", name: "Sofía Luna" },
];
const DEMO_EMAILS = [DEMO_OWNER.email, ...DEMO_TEAM.map(t => t.email)];

function adminClient() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL,
    process.env.SUPABASE_SECRET_KEY,
    { auth: { persistSession: false, autoRefreshToken: false } },
  );
}

/** Development keeps sessions for the gates; production replaces the user
 * so an old access token cannot regain the rebuilt demo (review of #651). */
async function ensureUser(pg, admin, email, name, production) {
  return resetDemoUser(pg, admin, email, name, demoPassword(), production);
}

/**
 * The connected Stripe account, kept aside across a reseed.
 *
 * Onboarding is slow, done by a person on Stripe's own site, and the account
 * that comes out of it belongs to the restaurant forever. The row here does
 * not: reseeding deletes it and writes a fresh one, which silently threw the
 * link away and left the app with no way back — the only button is "connect",
 * which creates ANOTHER account. That is how four of them accumulated with one
 * fully onboarded and none of them referenced.
 */
let keptStripe = null;

/** Removes Demo Bistro (cascades all its data); reseeding keeps the logins. */
export async function dropMock(pg, { keepLogins = false } = {}) {
  const { rows } = await pg.query(
    "select id, stripe_account_id, stripe_charges_enabled from restaurants where name = $1",
    [DEMO_RESTAURANT],
  );
  for (const r of rows) {
    // A real test account survives a reseed; a gate's lent fake never does.
    if (r.stripe_account_id && !isLentAccount(r.stripe_account_id)) {
      keptStripe = {
        stripe_account_id: r.stripe_account_id,
        stripe_charges_enabled: r.stripe_charges_enabled,
      };
    }
    await pg.query("delete from restaurants where id = $1", [r.id]);
    // Demo consent is fixture data, not a real contract to retain on reseed.
    await pg.query("delete from restaurant_accounting_records where restaurant_id = $1 and source_table = 'terms_acceptances'", [r.id]);
  }
  if (keepLogins) return rows.length;
  const admin = adminClient();
  for (const email of DEMO_EMAILS) {
    const { rows: u } = await pg.query("select id from auth.users where email = $1", [
      email,
    ]);
    if (u[0]) await admin.auth.admin.deleteUser(u[0].id);
  }
  return rows.length;
}

// Order timing: weight orders toward lunch (12–15) and dinner (19–22).
const HOUR_WEIGHTS = [
  0, 0, 0, 0, 0, 0, 0, 1, 2, 3, 3, 5, 9, 10, 8, 4, 3, 3, 6, 10, 10, 7, 3, 1,
];
function weightedHour() {
  const total = HOUR_WEIGHTS.reduce((s, w) => s + w, 0);
  let r = Math.random() * total;
  for (let h = 0; h < 24; h++) {
    r -= HOUR_WEIGHTS[h];
    if (r < 0) return h;
  }
  return 13;
}

/** A random order timestamp within the last `days`, weekend- and recency-biased. */
function randomOrderDate(days) {
  // Bias toward recent days: square of a uniform pushes mass toward 0 (today).
  let back = Math.floor(Math.pow(Math.random(), 2) * days);
  const d = new Date();
  d.setDate(d.getDate() - back);
  // Weekends are busier — occasionally pull a weekday order onto Fri/Sat.
  const dow = d.getDay();
  if (dow !== 0 && dow !== 5 && dow !== 6 && Math.random() < 0.25) {
    d.setDate(d.getDate() - ((dow + 2) % 7)); // nudge toward the weekend
  }
  d.setHours(weightedHour(), randInt(0, 59), randInt(0, 59), 0);
  // Never in the future. Pulling a late hour back by three was not enough in
  // the morning — seeded at 04:40, a 20:25 order stayed 12 hours ahead, and
  // the board and today's numbers showed food nobody had ordered yet. The
  // same hour a day earlier keeps the shape of the day.
  while (d > new Date()) d.setDate(d.getDate() - 1);
  return d;
}

/** Builds one order's line items from the demo menu, with extras + modifiers. */
function buildLines(products) {
  const chosen = sample(products, randInt(1, 4));
  return chosen.map(p => {
    const extras = p.extras.length && Math.random() < 0.4 ? sample(p.extras, randInt(1, 2)) : [];
    const mods = {};
    if (p.modifiers.length && Math.random() < 0.6) {
      for (const m of p.modifiers) {
        if (m.type === "single") mods[m.label] = sample(m.options, 1)[0];
        else mods[m.label] = sample(m.options, randInt(1, m.options.length));
      }
    }
    return {
      itemId: p.id,
      name: p.name,
      emoji: p.emoji,
      price: Number(p.price),
      qty: randInt(1, 3),
      mods,
      extras: extras.map(e => ({ id: e.id, name: e.name, emoji: e.emoji, price: Number(e.price) })),
      // As the app writes it: a line carries its section's station, or the
      // bar never saw a seeded drink (owner's question, 2026-11-11).
      ...(p.station === "bar" ? { station: "bar" } : {}),
    };
  });
}

const round2 = n => Math.round(n * 100) / 100;

/** Draws a tip amount for an order (mostly none, sometimes a %, rarely custom). */
function pickTip(subtotal) {
  const r = Math.random();
  if (r < 0.55) return 0;
  if (r < 0.95) return round2(subtotal * sample([0.1, 0.15, 0.2], 1)[0]);
  return sample([10, 20, 25, 30, 50], 1)[0]; // a round custom amount
}

/**
 * Rebuilds Demo Bistro. `production` replaces demo logins so old tokens
 * cannot regain access; pass it on every production target.
 */
export async function seedMock(pg, { production = false } = {}) {
  demoPassword(); // Refuse missing credentials before deleting the demo.
  if (!process.env.SUPABASE_SECRET_KEY) {
    throw new Error("SUPABASE_SECRET_KEY missing — needed to create demo logins.");
  }
  // Historical receipts are written as the backfill writes them. The setting
  // lives on this connection, so it is cleared however the seed ends: a
  // caller reusing the client must never write real sales as history.
  await pg.query("select set_config('tabletap.allocation_origin', 'fixture_history', false)");
  try {
    return await seedDemo(pg, production);
  } finally {
    await pg.query("select set_config('tabletap.allocation_origin', '', false)");
  }
}

async function seedDemo(pg, production) {
  await dropMock(pg, { keepLogins: true }); // Development keeps sessions; production replaces logins below.

  const admin = adminClient();
  const ownerId = await ensureUser(pg, admin, DEMO_OWNER.email, DEMO_OWNER.name, production);

  // ── Restaurant + tables ──
  const {
    rows: [rest],
  } = await pg.query(
    // A printer, for the same reason as `allow_pay_later` below: the CloudPRNT
    // endpoint is the one route in the app with no api case at all, and it
    // could not have one — the seed configured no printer, so there was no
    // token to call it with and nothing queued for it to hand over. It is an
    // UNAUTHENTICATED url that returns kitchen tickets, which is the last
    // route that should go unchecked.
    //
    // Fresh random bytes every seed, never a constant: `db:mock --prod` exists,
    // and a known credential written into a repository is a different bug from
    // the one being fixed.
    //
    // `allow_pay_later` on, and not as a decoration. Nobody has ever connected
    // a Stripe account in development, so /api/checkout — the route that takes
    // the diner's money — refused every probe at the door and reported a clean
    // pass having run none of its own code. Paying at the counter walks the
    // same path (verify the cart, price it, write the order) and needs no
    // Stripe at all, so with this on the route can finally be exercised.
    // `plan_status` is spelled out because its column default is 'trialing'
    // and `trial_ends_at` has no default at all — so an insert that mentions
    // neither lands on a trial with no end, which never expires and shows the
    // owner "Prueba · quedan 0 días" for ever. The demo restaurant is meant to
    // look like somebody's real subscribed business.
    // With the current terms accepted by its owner, like every seeded account:
    // without it the demo opened on the terms modal after every rebuild.
    `insert into restaurants (name, tagline, logo, currency, service_pct, service_enabled, accepting_orders, owner_id, plan, plan_status, allow_pay_later, print_token, auto_print_kitchen,
                              terms_version, terms_accepted_at, terms_accepted_email)
     values ($1, 'Cocina fresca, servicio rápido', '🍽️', 'MXN', 0, false, true, $2, 'casa', 'active', true, $3, true, $4, now(), $5) returning id`,
    [DEMO_RESTAURANT, ownerId, randomBytes(32).toString("base64url"), TERMS_VERSION, DEMO_OWNER.email],
  );
  const rid = rest.id;

  // Everything a ticket can print about its issuer, so the demo's looks like a
  // real one. All of it is invented: the RFC's check digit is wrong on purpose
  // and the street does not exist, so nobody's data is on a demo ticket.
  await pg.query(
    `update restaurants set legal_name = 'Demo Bistro Ficticio, S.A. de C.V.', rfc = 'DBF010101AA0', tax_regime = '601',
            address_street = 'Calle de la Demostración', address_ext_number = '123', address_int_number = '4',
            address_postal_code = '06000', address_colonia = 'Centro', address_municipality = 'Cuauhtémoc',
            address_state = 'Ciudad de México', ticket_phone = '55 0000 0000', factura_contact = 'facturas@demo-bistro.example'
      where id = $1`, [rid],
  );

  // Hand the connected account back to the restaurant that owns it.
  if (keptStripe) {
    await pg.query(
      "update restaurants set stripe_account_id = $2, stripe_charges_enabled = $3 where id = $1",
      [rid, keptStripe.stripe_account_id, keptStripe.stripe_charges_enabled],
    );
    console.log(`  Stripe link kept: ${keptStripe.stripe_account_id}`);
  }

  // Pickup is on in the development seed and in the presentation demo, whose
  // kept Stripe link opens intake for real. The development demo has no card
  // processor, so intake still answers "off": a gate that needs it open lends
  // a fake account for that check and takes it back
  // (scripts/lent-stripe-account.mjs says why it must not stay).
  if (!production || FEED_DEMO) {
    await pg.query(
      `insert into restaurant_pickup_settings (restaurant_id, enabled, prep_minutes, hours)
       values ($1, true, 20, $2)`,
      [rid, JSON.stringify({ enabled: true, rules: [{ days: [0, 1, 2, 3, 4, 5, 6], allDay: true }] })],
    );
  }

  const tables = await bulkInsert(
    pg,
    "restaurant_tables",
    ["restaurant_id", "label", "seats"],
    [2, 2, 4, 4, 4, 4, 4, 6, 6, 8].map((seats, i) => [rid, String(i + 1), seats]),
    "id, label",
  );

  // ── Menus (rich catalog via the shared populator) ──
  //
  // Weekend Brunch carries the hours its name promises. It had none, so the
  // whole menu-hours path — a menu that closes, the checkout that refuses an
  // order for it, the diner's screen saying so — was never once exercised by
  // the demo or by any gate that reads it. Main Menu deliberately keeps no
  // schedule: something has to be open at whatever hour the sweep runs.
  const BRUNCH_HOURS = {
    enabled: true,
    rules: [{ days: [0, 6], allDay: false, start: "09:00", end: "14:00" }],
  };
  for (const [name, sort, schedule] of [
    ["Menú principal", 0, null],
    ["Brunch de fin de semana", 1, BRUNCH_HOURS],
  ]) {
    const {
      rows: [m],
    } = await pg.query(
      "insert into menus (restaurant_id, name, active, sort_order, schedule) values ($1, $2, true, $3, $4) returning id",
      [rid, name, sort, schedule ? JSON.stringify(schedule) : null],
    );
    await populateMenu(pg, rid, m.id);
  }

  // Showcase option groups (modifiers) on a handful of products.
  const { rows: allProducts } = await pg.query(
    STABLE_DISHES,
    [rid],
  );
  const spice = { label: "Nivel de picante", type: "single", options: ["Suave", "Medio", "Picante"] };
  const size = { label: "Tamaño", type: "single", options: ["Regular", "Grande"] };
  const milk = { label: "Leche", type: "multi", options: ["Avena", "Soya", "Almendra"] };
  for (const p of sample(allProducts, Math.min(6, allProducts.length))) {
    const mods = /latte|^té /i.test(p.name)
      ? [size, milk]
      : [spice];
    await pg.query("update menu_items set modifiers = $2 where id = $1", [
      p.id,
      JSON.stringify(mods),
    ]);
  }

  // Dietary / allergen tags on products whose names imply them, so the demo
  // shows the badges and the customer filter.
  const dietaryFor = name => {
    const tags = [];
    if (/ensalada|edamame|vegetariano|arroz/i.test(name)) tags.push("vegetarian");
    if (/ensalada|edamame|vegetariano|limonada|^té |^agua /i.test(name)) tags.push("vegan");
    if (/ensalada|arroz|edamame|rib eye|salmón|papas a la francesa/i.test(name)) tags.push("gluten_free");
    if (/alitas|curry|taco|nacho|ramen/i.test(name)) tags.push("spicy");
    if (/salmón|calamar|pescado/i.test(name)) tags.push("seafood");
    return [...new Set(tags)];
  };
  for (const p of allProducts) {
    const tags = dietaryFor(p.name);
    if (tags.length) {
      await pg.query("update menu_items set dietary = $2 where id = $1", [p.id, tags]);
    }
  }

  // ── Team (manager + kitchen) with names, plus an activity log ──
  const logs = [];
  for (const member of DEMO_TEAM) {
    const uid = await ensureUser(pg, admin, member.email, member.name, production);
    await pg.query(
      `insert into staff (restaurant_id, user_id, email, role) values ($1, $2, $3, $4)
       on conflict (user_id) do update set restaurant_id = $1, role = $4`,
      [rid, uid, member.email, member.role],
    );
    logs.push([rid, DEMO_OWNER.email, "created", member.role, member.email]);
  }
  logs.push([rid, DEMO_OWNER.email, "updated", "manager", DEMO_TEAM[0].email]);

  // ── Daily digest: one confirmed outside recipient and one still pending, so
  // the owner's settings card has both states to show (example.test never
  // receives mail). Fixed stop tokens keep reseeds identical. ──
  await pg.query("delete from digest_recipients where restaurant_id = $1", [rid]);
  await pg.query(
    `insert into digest_recipients (restaurant_id, email, status, stop_token, added_by, confirmed_at)
     values ($1, 'contador@example.test', 'confirmed', $2, $3, now()),
            ($1, 'socio@example.test', 'pending', $4, $3, null)`,
    [rid, "demoDigestStopConfirmed00000000000000000000", DEMO_OWNER.email, "demoDigestStopPending0000000000000000000000"],
  );
  // Show confirmed and pending addresses with delivery off. Drop/reseed
  // removes these rows and the historical send through the restaurant FK.
  const stockConfirmHash = randomBytes(32).toString("hex");
  await pg.query(
    `insert into stock_email_recipients (restaurant_id, email, status, stop_token, added_by, confirmed_at, confirm_token_hash)
     values ($1, 'inventario@example.test', 'confirmed', $2, $3, now(), null),
            ($1, 'compras@example.test', 'pending', $4, $3, null, $5)`,
    [rid, randomBytes(32).toString("base64url"), DEMO_OWNER.email, randomBytes(32).toString("base64url"), stockConfirmHash],
  );
  await pg.query(
    `insert into stock_email_sends (restaurant_id, send_day, status, claimed_at, finished_at)
     values ($1, current_date - 1, 'sent', now() - interval '1 day', now() - interval '1 day')`,
    [rid],
  );
  await bulkInsert(
    pg,
    "user_logs",
    ["restaurant_id", "actor_email", "action", "target_role", "target_email"],
    logs,
  );

  // Ingredients, recipes and a supplier's rise, for the costs screen.
  await seedCosts(pg, rid);
  // Recipes must exist before sales freeze their ingredient consumption.

  // ── Orders: menu with extras + modifiers for realistic line items ──
  const { rows: products } = await pg.query(
    `select p.id, p.name, p.emoji, p.price, p.modifiers, c.station, c.name as section, m.sort_order as menu_order,
       coalesce(
         json_agg(json_build_object('id', a.id, 'name', a.name, 'emoji', a.emoji, 'price', a.price) order by a.name)
           filter (where a.id is not null), '[]'
       ) as extras
     from menu_items p
     left join categories c on c.id = p.category_id
     left join item_addons ia on ia.product_id = p.id
     left join menu_items a on a.id = ia.addon_id
     left join menus m on m.id = p.menu_id
     where p.restaurant_id = $1 and not p.is_addon and p.available
     group by p.id, c.station, c.name, c.sort_order, m.sort_order
     order by m.sort_order, c.sort_order, p.sort_order, p.name`,
    [rid],
  );

  const orderCols = [
    "restaurant_id",
    "table_id",
    "table_label",
    "status",
    "subtotal",
    "service_fee",
    "tip",
    "total",
    "currency",
    "items",
    "paid",
    "stripe_refund_id",
    "created_at",
    // How it was paid, what was discounted and what we took: without this
    // Analytics and the history look flat and the fee report comes out at zero.
    "pay_method",
    "discount",
    "coupon_code",
    "platform_fee",
    "receipt_sent_at",
  ];
  const orderRows = [];
  const HISTORY_DAYS = 60;
  const HISTORY_COUNT = 520;
  for (let i = 0; i < HISTORY_COUNT; i++) {
    const lines = buildLines(products);
    const subtotal = round2(
      lines.reduce(
        (s, l) => s + (l.price + l.extras.reduce((x, e) => x + e.price, 0)) * l.qty,
        0,
      ),
    );
    const serviceFee = round2(subtotal * 0.1);
    const tip = pickTip(subtotal);
    // The presentation restaurant cancels like a real one (about 1.5%), so its
    // refunds-to-confirm list is a handful, not thirty.
    const cancelled = Math.random() < (FEED_DEMO ? 0.015 : 0.07);
    const t = tables[randInt(0, tables.length - 1)];
    const when = randomOrderDate(HISTORY_DAYS);
    // Two in three pay by card; of those, one in five asks for the receipt by
    // email.
    const byCard = Math.random() < 0.66;
    const coupon = !cancelled && Math.random() < 0.12;
    const discount = coupon ? round2(subtotal * 0.1) : 0;
    orderRows.push([
      rid,
      t.id,
      t.label,
      cancelled ? "cancelled" : "completed",
      subtotal,
      serviceFee,
      tip,
      round2(subtotal + serviceFee + tip),
      "MXN",
      JSON.stringify(lines),
      true,
      cancelled ? `re_demo_${i}` : null,
      when.toISOString(),
      cancelled ? null : byCard ? "card" : "cash",
      discount,
      coupon ? "BIE-N10" : null,
      // Our fee only exists when they paid by card.
      cancelled || !byCard ? 0 : 0.75,
      !cancelled && byCard && Math.random() < 0.2
        ? new Date(when.getTime() + randInt(1, 9) * 60000).toISOString()
        : null,
    ]);
  }

  // A few LIVE orders today so the board isn't empty (one per active status).
  const now = new Date();
  for (const status of ["received", "received", "preparing", "ready"]) {
    const lines = buildLines(products);
    const subtotal = round2(
      lines.reduce(
        (s, l) => s + (l.price + l.extras.reduce((x, e) => x + e.price, 0)) * l.qty,
        0,
      ),
    );
    const serviceFee = round2(subtotal * 0.1);
    const tip = pickTip(subtotal);
    const t = tables[randInt(0, tables.length - 1)];
    const when = new Date(now.getTime() - randInt(2, 90) * 60000);
    orderRows.push([
      rid,
      t.id,
      t.label,
      status,
      subtotal,
      serviceFee,
      tip,
      round2(subtotal + serviceFee + tip),
      "MXN",
      JSON.stringify(lines),
      true,
      null,
      when.toISOString(),
      "card",
      0,
      null,
      0.75,
      null,
    ]);
  }
  await bulkInsert(pg, "orders", orderCols, orderRows);

  // One ready pickup exercises the counter desk; one completed handoff makes
  // the tracker and order history show the resolved state. Contacts are fake
  // and live only in the server-only private table. Their payments come from
  // the ledger step below, which writes one for every paid order.
  if (!production || FEED_DEMO) {
    const pickupDish = products[0];
    const pickupLines = [{ itemId: pickupDish.id, name: pickupDish.name, price: Number(pickupDish.price),
      qty: 1, mods: {}, extras: [] }];
    const total = Number(pickupDish.price);
    const pickupIds = [randomUUID(), randomUUID()];
    const readyAt = new Date(Date.now() - 5 * 60_000).toISOString();
    const pickedAt = new Date(Date.now() - 45 * 60_000).toISOString();
    for (const [i, id] of pickupIds.entries()) {
      const pickedUp = i === 1;
      const at = pickedUp ? pickedAt : readyAt;
      await pg.query(
        `insert into orders (id, restaurant_id, status, subtotal, service_fee, tip, total, currency,
           items, paid, pay_method, created_at, fulfilment)
         values ($1, $2, $3, $4, 0, 0, $4, 'MXN', $5, true, 'card', $6, 'pickup')`,
        [id, rid, pickedUp ? "completed" : "ready", total, JSON.stringify(pickupLines), at],
      );
      await pg.query(
        `insert into order_pickups (order_id, restaurant_id, status, prep_minutes, promised_at,
           confirmed_at, ready_at, picked_up_at, picked_up_by)
         values ($1, $2, $3, 20, $4, $5, $6, $7, $8)`,
        [id, rid, pickedUp ? "picked_up" : "ready", new Date(new Date(at).getTime() - 20 * 60_000).toISOString(),
          at, at, pickedUp ? at : null, pickedUp ? DEMO_TEAM.find(t => t.role === "cashier").email : null],
      );
      await pg.query(
        `insert into order_pickup_private (order_id, restaurant_id, customer_name, email)
         values ($1, $2, $3, $4)`,
        [id, rid, pickedUp ? "Cliente Demo" : "Ana Demo", "cliente@example.com"],
      );
    }
  }

  // ── The ledger, with somebody's name on the cash ───────────────────────
  //
  // Written here rather than left to the backfill in schema.sql. That backfill
  // exists for orders settled before the ledger did — real history, where who
  // took the cash is genuinely unrecoverable — and it names nobody, correctly.
  //
  // The trouble is that this seeder keeps MAKING new history, and the backfill
  // then anonymises it: a freshly seeded dev database failed `pnpm money` with
  // "cash payment(s) with nobody named", and did so intermittently, because it
  // depended on where the random dates fell relative to the first payment that
  // did name someone. A gate that fails on a clean checkout teaches people to
  // ignore the gate.
  //
  // So the demo says what the app requires: cash was handed to a person. The
  // backfill skips these, because it only inserts where none exists.
  const takers = DEMO_TEAM.filter(m => m.role === "cashier" || m.role === "waiter").map(m => m.email);
  const { rows: settled } = await pg.query(
    `select id, restaurant_id, session_id, total, tip, pay_method, created_at
       from orders where restaurant_id = $1 and account_id is null and paid and total > 0`,
    [rid],
  );
  if (settled.length > 0) {
    await bulkInsert(
      pg,
      "payments",
      // With its tip: a payment whose tip disagrees with its order's is
      // flagged breakdown_unknown, and money-check then reported every seeded
      // sale with a tip as "breakdown unknown" (audit 2026-12-01).
      ["restaurant_id", "order_id", "session_id", "amount", "tip", "method", "actor_email", "created_at", "recorded_at"],
      settled.map((o, i) => {
        const cash = o.pay_method === "cash";
        return [
          o.restaurant_id, o.id, o.session_id, o.total, o.tip ?? 0, cash ? "cash" : "card",
          // Card is taken by the diner's own phone; nobody is holding it.
          // Chosen by position rather than at random, so the log written below
          // can name the same person without a second roll of the dice.
          cash ? takers[i % takers.length] : null,
          // Recorded when it was taken: left to the default, every past sale
          // would read as having arrived after its day's deposit was marked.
          o.created_at, o.created_at,
        ];
      }),
    );

    // The corte is built from the activity log, and the ledger from payments.
    // `pnpm money` compares them, so the demo has to write both or it reports a
    // drift that only exists in the seed data.
    const cashPaid = settled.filter(o => o.pay_method === "cash");
    if (cashPaid.length > 0) {
      const takerOf = new Map(
        settled.map((o, i) => [o.id, o.pay_method === "cash" ? takers[i % takers.length] : null]),
      );
      await bulkInsert(
        pg,
        "user_logs",
        ["restaurant_id", "actor_email", "entity", "action", "detail", "created_at"],
        cashPaid.map(o => [
          rid, takerOf.get(o.id), "bill", "paid",
          `code=ORD-${o.id.replace(/-/g, "").slice(0, 4).toUpperCase()} amount=${Number(o.total).toFixed(2)} method=cash`,
          o.created_at,
        ]),
      );
    }
  }

  // ── Sittings: the table as the floor lives it ──────────────────────────
  // Every historical order belongs to a sitting that has closed; a couple are
  // still open today, which is what fills "Open bills" and the busy tables.
  const { rows: seeded } = await pg.query(
    "select id, table_id, created_at, paid from orders where restaurant_id = $1 and table_id is not null order by created_at",
    [rid],
  );
  // One sitting per table per day: it is how they group in reality.
  const byDay = new Map();
  for (const o of seeded) {
    const key = `${o.table_id}:${new Date(o.created_at).toISOString().slice(0, 10)}`;
    if (!byDay.has(key)) byDay.set(key, []);
    byDay.get(key).push(o);
  }
  // Two statements for all ~300 sittings, not two per sitting. One round trip
  // and one commit each was ~600 serial statements per seed, the largest part
  // of `db:mock`'s time and of the dev database's write I/O (gate-db-io
  // review, 2026-11-13). The ids are made here so each order can be pointed at
  // its sitting without relying on the order `returning` comes back in.
  const sittings = [...byDay].map(([key, group]) => ({
    id: randomUUID(),
    tableId: key.split(":")[0],
    opened: new Date(group[0].created_at).toISOString(),
    // Paid and gone 45 minutes after the last order, or now if that is later
    // than now: a sitting cannot have closed in the future.
    closed: new Date(Math.min(new Date(group[group.length - 1].created_at).getTime() + 45 * 60000, Date.now())).toISOString(),
    orderIds: group.map(o => o.id),
  }));
  await pg.query(
    `insert into table_sessions (id, restaurant_id, table_id, opened_at, closed_at, close_reason)
     select s.id, $1, s.table_id, s.opened_at, s.closed_at, 'paid'
       from unnest($2::uuid[], $3::uuid[], $4::timestamptz[], $5::timestamptz[])
         as s(id, table_id, opened_at, closed_at)`,
    [rid, sittings.map(s => s.id), sittings.map(s => s.tableId), sittings.map(s => s.opened), sittings.map(s => s.closed)],
  );
  const assigned = sittings.flatMap(s => s.orderIds.map(orderId => [orderId, s.id]));
  await pg.query(
    `update orders o set session_id = a.session_id
       from unnest($2::uuid[], $3::uuid[]) as a(order_id, session_id)
      where o.id = a.order_id and o.restaurant_id = $1`,
    [rid, assigned.map(([orderId]) => orderId), assigned.map(([, sessionId]) => sessionId)],
  );

  // ── Open bills: three tables seated right now ──────────────────────────
  const openTables = sample(tables, 3);
  const openBills = [];
  for (const [i, t] of openTables.entries()) {
    const {
      rows: [session],
    } = await pg.query(
      "insert into table_sessions (restaurant_id, table_id) values ($1, $2) returning id",
      [rid, t.id],
    );
    // Each round came from a different phone at the table. The demo shows a
    // bill mid-split, and a bill can only be divided between the devices that
    // ordered on it — one phone's three rounds is one person, not three.
    const rounds = randInt(2, 3);
    for (let k = 0; k < rounds; k++) {
      const lines = buildLines(products);
      const subtotal = round2(
        lines.reduce((sum, l) => sum + (l.price + l.extras.reduce((x, e) => x + e.price, 0)) * l.qty, 0),
      );
      const serviceFee = round2(subtotal * 0.1);
      const {
        rows: [o],
      } = await pg.query(
        `insert into orders (restaurant_id, table_id, table_label, session_id, status, subtotal,
           service_fee, tip, total, currency, items, paid, created_at, diner)
         values ($1,$2,$3,$4,'ready',$5,$6,0,$7,'MXN',$8,false,$9,$10) returning id`,
        [
          rid, t.id, t.label, session.id, subtotal, serviceFee,
          round2(subtotal + serviceFee), JSON.stringify(lines),
          // The first table is the oldest bill, so it heads the list. It is
          // never the one divided below, and a gate that opens the first bill
          // must not land on a split at random (promises, 2026-11-10).
          new Date(Date.now() - (i === 0 ? randInt(100, 120) : randInt(15, 90)) * 60000).toISOString(),
          `demo-phone-${k + 1}`,
        ],
      );
      openBills.push({ orderId: o.id, table: t, sessionId: session.id });
    }
  }

  // ── Three sales the till rang without a connection ─────────────────────
  // So Analytics' review of offline sales has something to show: one charged
  // at an older price (MX$2.50 over today's menu), one whose dish has since
  // left the menu and could not be compared. With none seeded, no gate ever
  // rendered that card. The third matches the menu and is dated inside the
  // closed shift seeded below, after its count — the late arrival the shift
  // record has to show. A fourth, by card in the terminal's legacy history,
  // arrived after that day's deposit was marked (seeded just
  // below) — the late sale the deposit has to show. Each names the cashier who
  // took it, in the ledger and in the log — money nobody took, or a log that
  // disagrees with the ledger, is what `pnpm money` refuses. Arrived now, so
  // their `recorded_at` is now, later than the moment each happened.
  let lateCard = null;
  const legacyTerminal = legacyTerminalTimes();
  for (const [minutesAgo, drift, method] of [[30 * 60, 2.5, "cash"], [54 * 60, null, "cash"], [45, 0, "cash"], [72 * 60, 0, "card"]]) {
    const lines = buildLines(products);
    const subtotal = round2(
      lines.reduce((sum, l) => sum + (l.price + l.extras.reduce((x, e) => x + e.price, 0)) * l.qty, 0),
    );
    const at = method === "card" ? legacyTerminal.saleAt : new Date(Date.now() - minutesAgo * 60000).toISOString();
    const {
      rows: [sale],
    } = await pg.query(
      `insert into orders (restaurant_id, status, subtotal, service_fee, tip, total, currency, items,
         paid, pay_method, created_at, offline_at, offline_drift)
       values ($1, 'completed', $2, 0, 0, $2, 'MXN', $3, true, $6, $4, $4, $5) returning id`,
      [rid, subtotal, JSON.stringify(lines), at, drift, method],
    );
    await pg.query(
      `insert into payments (restaurant_id, order_id, amount, method, actor_email, created_at)
       values ($1, $2, $3, $5, 'demo-cashier@tabletap.shop', $4)`,
      [rid, sale.id, subtotal, at, method],
    );
    if (method === "card") lateCard = { at, amount: subtotal };
    // Logged as money taken, as `ringOffline` does: the corte reads the log,
    // and `pnpm money` holds it to the ledger.
    await pg.query(
      `insert into user_logs (restaurant_id, actor_email, entity, action, detail, created_at)
       values ($1, 'demo-cashier@tabletap.shop', 'bill', 'paid', $2, $3)`,
      [rid, `code=ORD-${sale.id.replace(/-/g, "").slice(0, 4).toUpperCase()} amount=${subtotal.toFixed(2)} method=${method}`, at],
    );
  }
  // An unsigned legacy mark, before manifests existed, with its late card
  // sale. Pin both historical dates before that era: a rolling deposit date
  // eventually crossed the cutoff and made a new seed claim modern evidence
  // it never held. Modern examples below use the real signed writer.
  {
    const day = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Mexico_City" }).format(new Date(lateCard.at));
    const expected = 500;
    const lateNet = round2(lateCard.amount * (1 - 3.5 / 100));
    await pg.query(
      `insert into terminal_deposits (restaurant_id, sales_day, currency, expected, received, recorded_by, created_at)
       values ($1, $2, 'MXN', $3, $4, 'demo-manager@tabletap.shop', $5)
       on conflict (restaurant_id, sales_day, currency) where currency is not null do nothing`,
      [rid, day, expected, round2(expected + lateNet), legacyTerminal.depositAt],
    );
  }

  // ── The ledger for everything already settled ─────────────────────────
  // The demo has to look like a restaurant that has been trading, and money
  // received is part of that: the till card and the daily count both read from
  // what was actually taken, not from which orders are ticked. Recorded when
  // it was taken: a seed that left `recorded_at` at the moment it ran made
  // every past card sale look like it arrived after its deposit.
  await pg.query(
    `insert into payments (restaurant_id, order_id, session_id, amount, tip, method, created_at, recorded_at)
     select o.restaurant_id, o.id, o.session_id, o.total, coalesce(o.tip, 0),
            case when coalesce(o.pay_method, '') = 'cash' then 'cash' else 'card' end,
            o.created_at, o.created_at
       from orders o
      where o.restaurant_id = $1
        and o.account_id is null
        and o.paid
        and o.total > 0
        and not exists (select 1 from payments p where p.order_id = o.id)`,
    [rid],
  );

  // ── A written-off bill: the customer left without paying ───────────────
  const walkoutTable = tables.find(t => !openTables.includes(t)) ?? tables[0];
  const walkoutLines = buildLines(products);
  const walkoutSub = round2(
    walkoutLines.reduce((sum, l) => sum + (l.price + l.extras.reduce((x, e) => x + e.price, 0)) * l.qty, 0),
  );
  const {
    rows: [walkoutSession],
  } = await pg.query(
    `insert into table_sessions (restaurant_id, table_id, opened_at, closed_at, close_reason)
     values ($1, $2, now() - interval '3 days', now() - interval '3 days' + interval '2 hours', 'written_off')
     returning id`,
    [rid, walkoutTable.id],
  );
  await pg.query(
    `insert into orders (restaurant_id, table_id, table_label, session_id, status, subtotal,
       service_fee, tip, total, currency, items, paid, written_off, write_off_reason,
       write_off_note, written_off_by, written_off_at, created_at)
     values ($1,$2,$3,$4,'completed',$5,0,0,$5,'MXN',$6,false,true,'walkout',
       'La mesa salió mientras el mesero estaba en la cocina.',$7, now() - interval '3 days',
       now() - interval '3 days')`,
    [rid, walkoutTable.id, walkoutTable.label, walkoutSession.id, walkoutSub,
     JSON.stringify(walkoutLines), DEMO_TEAM[0].email],
  );

  // ── Promotions: a combo, a 2-for-1 and quantity pricing ────────────────
  // Icon groups: a restaurant that has already built its own, so the demo
  // shows the feature rather than an empty palette.
  for (const [variant, name, order, icons] of [
    ["addon", "Salsas de la casa", 0, [["🌶️", "Picante"], ["🥫", "BBQ"], ["🧄", "Ajo"]]],
    ["addon", "Lácteos", 1, [["🥛", "Leche"], ["🧈", "Mantequilla"], ["🍦", "Crema"]]],
    ["product", "Antojitos", 0, [["🌮", "Taco"], ["🫓", "Quesadilla"], ["🌯", "Burrito"]]],
  ]) {
    const {
      rows: [group],
    } = await pg.query(
      `insert into icon_groups (restaurant_id, variant, name, sort_order)
       values ($1,$2,$3,$4) returning id`,
      [rid, variant, name, order],
    );
    await bulkInsert(pg, "icon_group_items", ["group_id", "emoji", "label", "sort_order"],
      icons.map(([emoji, label], i) => [group.id, emoji, label, i]));
  }

  // The eight built-ins are seeded by the database when the restaurant is
  // created. These two are theirs: they show the list can be extended.
  await bulkInsert(
    pg,
    "dietary_tags",
    ["restaurant_id", "key", "label", "label_en", "emoji", "sort_order"],
    [
      [rid, "sin_azucar", "Sin azúcar", "Sugar-free", "🍬", 8],
      [rid, "de_la_casa", "Receta de la casa", "House recipe", "👩‍🍳", 9],
    ],
  );

  // Each offer gets dishes its name describes, from the main menu when it can:
  // one built from the brunch is off the menu on every weekday. Five different
  // dishes, whatever the draw left out of a section.
  const forPromo = [];
  for (const section of ["Platos fuertes", "Guarniciones", "Bebidas", "Bebidas", "Postres"]) {
    const free = shuffle(products).filter(p => !forPromo.some(q => q.name === p.name)).sort((a, b) => a.menu_order - b.menu_order);
    forPromo.push(free.find(p => p.section === section) ?? free[0]);
  }
  const {
    rows: [combo],
  } = await pg.query(
    `insert into promotions (restaurant_id, kind, name, emoji, description, combo_price, sort_order)
     values ($1,'combo','Comida del día','🍱','Plato fuerte, guarnición y bebida',$2,0) returning id`,
    [rid, round2(forPromo.slice(0, 3).reduce((sum, p) => sum + Number(p.price), 0) * 0.8)],
  );
  await bulkInsert(pg, "promotion_items", ["promotion_id", "item_id", "qty"],
    forPromo.slice(0, 3).map(p => [combo.id, p.id, 1]));

  const {
    rows: [bogo],
  } = await pg.query(
    `insert into promotions (restaurant_id, kind, name, emoji, description, buy_qty, pay_qty, sort_order)
     values ($1,'bogo','2x1 en bebidas','🍹','Martes y miércoles',2,1,1) returning id`,
    [rid],
  );
  await bulkInsert(pg, "promotion_items", ["promotion_id", "item_id", "qty"],
    [[bogo.id, forPromo[3].id, 1]]);

  const {
    rows: [tiered],
  } = await pg.query(
    `insert into promotions (restaurant_id, kind, name, emoji, description, tiers, sort_order)
     values ($1,'tiered','Más postres, mejor precio','🍰','Para compartir',$2,2) returning id`,
    // The presentation restaurant prices the deal off the dessert itself: 15%
    // off two, 20% off three. The gates' seed keeps its fixed figures.
    [rid, JSON.stringify(FEED_DEMO
      ? [{ qty: 2, price: menuPrice(Number(forPromo[4].price) * 2 * 0.85 / PRICE_SCALE) },
        { qty: 3, price: menuPrice(Number(forPromo[4].price) * 3 * 0.8 / PRICE_SCALE) }]
      : [{ qty: 2, price: 95 }, { qty: 3, price: 130 }])],
  );
  await bulkInsert(pg, "promotion_items", ["promotion_id", "item_id", "qty"],
    [[tiered.id, forPromo[4].id, 1]]);

  // ── Coupons, with real redemptions behind them ─────────────────────────
  const { rows: coupons } = await pg.query(
    `insert into coupons (restaurant_id, code, kind, value, max_uses, uses_count, min_subtotal, created_by_email)
     values ($1,'BIE-N10','percent',10,null,0,150,$2),
            ($1,'HOL-A50','fixed',50,100,0,200,$2),
            ($1,'VIP-U15','percent',15,20,0,0,$2)
     returning id, code`,
    [rid, DEMO_OWNER.email],
  );
  const bienvenida = coupons.find(c => c.code === "BIE-N10");
  const { rows: redeemed } = await pg.query(
    "select id, total, discount, created_at from orders where restaurant_id = $1 and coupon_code = 'BIE-N10'",
    [rid],
  );
  if (redeemed.length > 0) {
    await bulkInsert(pg, "coupon_redemptions",
      ["restaurant_id", "coupon_id", "order_id", "code", "amount", "created_at"],
      redeemed.map(o => [rid, bienvenida.id, o.id, "BIE-N10", o.discount, o.created_at]));
    await pg.query("update coupons set uses_count = $2 where id = $1", [bienvenida.id, redeemed.length]);
  }

  // ── Dish ratings ──────────────────────────────────────────────────────
  const { rows: rateable } = await pg.query(
    `select o.id as order_id, o.items from orders o
      where o.restaurant_id = $1 and o.paid and o.status = 'completed'
      order by o.created_at desc limit 90`,
    [rid],
  );
  const { rows: menuIds } = await pg.query(
    STABLE_DISHES, [rid]);
  const byName = new Map(menuIds.map(m => [m.name, m.id]));
  const ratings = [];
  for (const o of rateable) {
    for (const line of (o.items ?? []).slice(0, 2)) {
      const itemId = byName.get(line.name);
      if (!itemId) continue;
      // Good overall, with the odd low one: a perfect 5.0 is not believable.
      const stars = Math.random() < 0.75 ? randInt(4, 5) : randInt(2, 3);
      ratings.push([rid, itemId, o.order_id, stars]);
    }
  }
  // The constraint is (order_id, item_id): drop repeats from the same order.
  const seen = new Set();
  const uniqueRatings = ratings.filter(r => {
    const k = `${r[2]}:${r[1]}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  await bulkInsert(pg, "dish_ratings", ["restaurant_id", "item_id", "order_id", "rating"], uniqueRatings);

  // ── Things waiting on a manager's decision ────────────────────────────
  // This is what lights the bar's badges: the owner walks in and sees work.
  // ── A table part-way through agreeing to divide its bill ──────────────
  // Proposed rather than frozen: the demo should show the asking, which is the
  // part a restaurant has never seen before. Nobody's money has moved.
  const splitting = openBills[0];
  if (splitting) {
    const {
      rows: [sp],
    } = await pg.query(
      `insert into bill_splits (restaurant_id, session_id, shares, proposed_by)
       values ($1, $2, 3, 'demo-phone-1') returning id`,
      [rid, splitting.sessionId],
    );
    await pg.query(
      `insert into bill_split_claims (split_id, share_no, diner) values ($1, 0, 'demo-phone-1')`,
      [sp.id],
    );
  }


  // ── A bill divided between three people, model 2 ──────────────────────
  // Through the real functions, as a table would get there: three slots at
  // once, a phone that tried to pay one by card and walked off (its attempt
  // expired and gave the slot back), and the waiter collecting another in
  // cash. Every gate then sees a part-paid split it must not break.
  // Big enough that each of three parts clears the card minimum (MX$10 /
  // US$0.50): a smaller random bill had its card hold refused, kept no slot
  // record, and failed db:mock now and then.
  let dividing = null, debt = null;
  for (const b of openBills) {
    if (b.sessionId === openBills[0].sessionId || b.sessionId === openBills[openBills.length - 1].sessionId) continue;
    const { rows: [d] } = await pg.query(
      "select * from public.sitting_split_debt($1, $2, $3, clock_timestamp())",
      [rid, b.sessionId, b.table.id],
    );
    if (d && d.debt_cents >= 3 * (d.currency === "USD" ? 50 : 1000)) { dividing = b; debt = d; break; }
  }
  if (dividing) {
    const { rows: [started] } = await pg.query(
      "select public.start_bill_split_v2($1, $2, $3, null, 3, $4, $5, gen_random_uuid(), 300) as r",
      [rid, dividing.table.id, dividing.sessionId, debt.debt_cents, debt.currency],
    );
    const split = started.r;
    if (split.outcome !== "started") throw new Error(`demo split did not start: ${JSON.stringify(split)}`);
    // Shaped like the real card path's attempt: the split, part 0's exact
    // amount and the split metadata. A placeholder one cent with no split was
    // rightly reported by `pnpm money` as a frozen amount that disagrees.
    const { rows: [first] } = await pg.query(
      "select amount_cents from bill_split_slots where split_id = $1 and share_no = 0", [split.split]);
    const { rows: [attempt] } = await pg.query(
      `insert into diner_checkouts (restaurant_id, stripe_account_id, livemode, currency, amount_cents, metadata, order_ids, status, split_id)
       values ($1, 'acct_demo_walked_off', false, $2, $4,
         jsonb_build_object('demo', 'walked off', 'split_id', $6::text, 'split_model', '2', 'settle_tip', '0'), $3, 'open', $5::uuid) returning id`,
      [rid, debt.currency, debt.order_ids, first.amount_cents, split.split, String(split.split)],
    );
    const { rows: [held] } = await pg.query("select public.reserve_split_slots_v1($1, $2, $3, null, '{0}', $4) as r", [rid, split.split, split.revision, attempt.id]);
    if (held.r?.outcome !== "reserved") throw new Error(`demo split hold was refused: ${JSON.stringify(held.r)}`);
    await pg.query("select public.release_split_slots_v1($1, $2)", [rid, attempt.id]);
    await pg.query("update diner_checkouts set status = 'expired' where id = $1", [attempt.id]);
    // The attempt's own record of what it paid for outlives its reservation.
    const { rows: [kept] } = await pg.query(
      "select count(*)::int as n from bill_split_checkout_slots where checkout_id = $1",
      [attempt.id],
    );
    if (kept.n !== 1) throw new Error("the walked-off attempt lost its slot record");
    const { rows: [slot] } = await pg.query(
      "select amount_cents from bill_split_slots where split_id = $1 and share_no = 1",
      [split.split],
    );
    const { rows: [cash] } = await pg.query(
      "select public.collect_split_slots_v1($1, $2, $3, '{1}', $4, $5, 0, 'cash', $6, gen_random_uuid()::text) as r",
      [rid, split.split, split.revision, slot.amount_cents, debt.currency, DEMO_TEAM[1].email],
    );
    if (cash.r.outcome !== "collected") throw new Error(`demo split slot was not collected: ${JSON.stringify(cash.r)}`);
    // The route logs what the cashier signs for, as a part payment does; the
    // corte and pnpm money read the drawer from it.
    await pg.query(
      `insert into user_logs (restaurant_id, actor_email, entity, action, detail)
       values ($1, $2, 'bill', 'collected', $3)`,
      [rid, DEMO_TEAM[1].email, `amount=${(slot.amount_cents / 100).toFixed(2)} tip=0.00 currency=${debt.currency} method=cash`],
    );
  }

  const waiting = openBills[0];
  await pg.query(
    `insert into discount_requests (restaurant_id, table_id, table_label, order_ids, code, amount, requested_by)
     values ($1,$2,$3,$4,'VIP-15',48.50,$5)`,
    [rid, waiting.table.id, waiting.table.label, [waiting.orderId], DEMO_TEAM[1].email],
  );
  const asking = openBills[openBills.length - 1];
  await pg.query(
    `insert into write_off_requests (restaurant_id, table_id, table_label, order_ids, amount, reason, note, requested_by)
     values ($1,$2,$3,$4,$5,'comp','Se les cayó el plato, va por la casa.',$6)`,
    [rid, asking.table.id, asking.table.label, [asking.orderId], 120, DEMO_TEAM[1].email],
  );

  // ── The trail all of this would have left ─────────────────────────────
  await bulkInsert(pg, "user_logs",
    ["restaurant_id", "actor_email", "entity", "action", "detail", "created_at"],
    [
      [rid, DEMO_TEAM[0].email, "bill", "written_off", `table=${walkoutTable.label} amount=${walkoutSub.toFixed(2)} reason=walkout`, new Date(Date.now() - 3 * 864e5).toISOString()],
      [rid, DEMO_TEAM[1].email, "bill", "requested", `table=${asking.table.label} reason=comp`, new Date(Date.now() - 36e5).toISOString()],
      [rid, DEMO_TEAM[1].email, "discount", "requested", `code=VIP-15 amount=48.50 table=${waiting.table.label}`, new Date(Date.now() - 18e5).toISOString()],
      [rid, DEMO_OWNER.email, "discount", "discounted", "code=BIE-N10 amount=32.00 table=4", new Date(Date.now() - 2 * 864e5).toISOString()],
      [rid, DEMO_OWNER.email, "coupon", "created", "code=VIP-15", new Date(Date.now() - 12 * 864e5).toISOString()],
      [rid, DEMO_OWNER.email, "promotion", "created", "name=Comida_del_día", new Date(Date.now() - 25 * 864e5).toISOString()],
    ]);

  // ── Founder, and what Stripe charges them ─────────────────────────────
  // The presentation copy (feed-demo, which can run on production) takes no
  // founder slot: those are numbered seats real restaurants hold, and slot 1
  // being taken would fail this update after the old demo was already gone.
  await pg.query(
    FEED_DEMO
      ? "update restaurants set subscribed_price = 1499 where id = $1"
      : "update restaurants set founding_number = coalesce(founding_number, 1), subscribed_price = 1499 where id = $1",
    [rid],
  );

  // ── Open service requests (call waiter / bill) on a few tables ──
  const reqTables = sample(tables, 3);
  await bulkInsert(
    pg,
    "service_requests",
    ["restaurant_id", "table_id", "table_label", "kind"],
    [
      [rid, reqTables[0].id, reqTables[0].label, "waiter"],
      [rid, reqTables[1].id, reqTables[1].label, "bill"],
      [rid, reqTables[2].id, reqTables[2].label, "waiter"],
    ],
  );

  // ── Stock, and the bell that watches it ────────────────────────────────
  // A few dishes are counted so the demo shows what tracked stock looks like:
  // one comfortable, one about to run out, one already gone. The rest stay
  // untracked, which is how most of a real menu looks.
  const counted = sample(
    (await pg.query(STABLE_DISHES, [rid])).rows,
    3,
  );
  if (counted.length === 3) {
    await pg.query("update menu_items set stock = 24 where id = $1", [counted[0].id]);
    await pg.query("update menu_items set stock = 3 where id = $1", [counted[1].id]);
    await pg.query(
      "update menu_items set stock = 0, available = false, stock_auto_off = true where id = $1",
      [counted[2].id],
    );
    await pg.query(
      "update restaurants set low_stock_alerts_enabled = true, low_stock_threshold = 5 where id = $1",
      [rid],
    );
    // The warnings those two counts would have raised, so the bell has
    // something in it the first time anybody opens the demo. One unread.
    await bulkInsert(
      pg,
      "notifications",
      ["restaurant_id", "kind", "data", "read_at"],
      [
        [rid, "low_stock", JSON.stringify({ itemId: counted[1].id, name: counted[1].name, stock: 3 }), null],
        [
          rid,
          "out_of_stock",
          JSON.stringify({ itemId: counted[2].id, name: counted[2].name, stock: 0 }),
          new Date().toISOString(),
        ],
      ],
    );
  }

  // ── Money taken twice ─────────────────────────────────────────────────
  // A card payment that arrived for a bill a waiter had already collected, so
  // Cuentas abiertas has a refund to list and the bell its notice — without
  // one, every gate measures that screen with the list missing. The payment
  // intent is made up and the demo has no Stripe account, so the screen says
  // to connect one rather than offering a refund Stripe would refuse. Its
  // currency is set here so the background check never asks Stripe about a
  // charge that does not exist, even after the demo connects an account.
  await bulkInsert(
    pg,
    "refunds_due",
    ["restaurant_id", "stripe_payment_intent", "amount", "currency", "table_label"],
    [[rid, "pi_demo_paid_twice", 84.5, "MXN", tables[2]?.label ?? "3"]],
  );
  await bulkInsert(
    pg,
    "notifications",
    ["restaurant_id", "kind", "data", "read_at"],
    [[rid, "refund_due", JSON.stringify({ amount: 84.5, currency: "MXN", table: tables[2]?.label ?? "3" }), null]],
  );

  // ── The cash drawer ───────────────────────────────────────────────────
  // A shift closed earlier — counted 20 short, and explained, with one offline
  // sale from inside it that arrived after the count (seeded above) — and one open
  // now, which started with 250 and had 120 taken out for a supplier. So the
  // register close shows both kinds of shift, the till offers to close one,
  // and every gate measures them full.
  const { rows: [closedShift] } = await pg.query(
    `insert into cash_shifts (restaurant_id, opened_by, opened_at, opening_amount, closed_by, closed_at,
                              counted_cash, expected_cash, difference, difference_note, explained_by)
     values ($1, 'demo-cashier@tabletap.shop', now() - interval '50 minutes', 200,
             'demo-cashier@tabletap.shop', now() - interval '40 minutes', 180, 200, -20,
             'Di cambio de más a la mesa 4', 'demo-cashier@tabletap.shop') returning id`,
    [rid],
  );
  const { rows: [openShift] } = await pg.query(
    `insert into cash_shifts (restaurant_id, opened_by, opened_at, opening_amount)
     values ($1, 'demo-cashier@tabletap.shop', now() - interval '30 minutes', 250) returning id`,
    [rid],
  );
  await bulkInsert(
    pg,
    "cash_movements",
    ["restaurant_id", "kind", "amount", "note", "actor_email", "shift_id", "status"],
    [
      [rid, "withdrawal", 120, "Pago al proveedor de verduras", "demo-cashier@tabletap.shop", openShift.id, "approved"],
      // A cashier's withdrawal awaiting a manager, so the drawer's approve and
      // reject controls exist for every gate that opens the register close.
      [rid, "withdrawal", 40, "Cambio para la caja", "demo-cashier@tabletap.shop", openShift.id, "pending"],
    ],
  );

  // A counter product and a kitchen printer with a ticket already through it,
  // so the printing screens have something real to show and `pnpm api` has a
  // queue to read. The oldest order stands in for one that has been printed;
  // nothing is left waiting, because a demo that permanently claims to have an
  // unprinted ticket is a demo with a red badge nobody can clear.
  //
  // Matched against the names this seeder actually writes, and checked: the
  // first attempt looked for words the menu did not use, found nothing, and
  // quietly seeded a demo with the feature switched off everywhere.
  const shelfItems = allProducts.filter(p =>
    /cerveza|vino|^agua /i.test(p.name),
  );
  if (shelfItems.length > 0) {
    await pg.query("update menu_items set skips_kitchen = true where id = any($1)", [
      shelfItems.map(p => p.id),
    ]);
  }
  await pg.query("update restaurants set auto_print_kitchen = true where id = $1", [rid]);
  const { rows: printed } = await pg.query(
    "select id from orders where restaurant_id = $1 order by created_at desc limit 1",
    [rid],
  );
  if (printed.length > 0) {
    const now = new Date().toISOString();
    // The restaurant prints kitchen tickets by itself, so if the newest order
    // is one still waiting at the pass, the trigger has already queued its
    // ticket — and inserting a second one failed the whole seed on the
    // unique key, whenever the dice put a `received` order last. Mark that
    // ticket printed instead of adding another.
    await pg.query(
      `insert into print_jobs (restaurant_id, order_id, kind, claimed_at, printed_at)
       values ($1, $2, 'kitchen', $3, $3)
       on conflict (order_id, kind) do update
         set claimed_at = excluded.claimed_at, printed_at = excluded.printed_at`,
      [rid, printed[0].id, now],
    );
  }

  // The visit card, with a card at every stage. Its own file, like the menu.
  await seedLoyalty(pg, rid);
  // Customer accounts, one owing across two days. Its own file too.
  await seedAccounts(pg, rid);
  await seedFacturas(pg, rid);
  await pg.query("select set_config('tabletap.allocation_origin', '', false)");
  // A gate fixture: an order with no dishes, charged and cancelled. In front of
  // a restaurant owner it is only a mystery MX$25.
  if (!FEED_DEMO) await seedAllocations(pg, rid);
  await seedOffline(pg, rid);
  await seedResolvedOffline(pg, rid);
  // Deposits from the restaurant's own card terminal, and voucher numbers.
  // Marked last, once the books are whole: the allocation backfill turns old
  // cancelled sales from voids into adjustments, and a deposit signed before
  // it named voids that `pnpm money` then found nowhere in the ledger.
  await seedTerminal(pg, rid);
  // Random historical cash receipts can overlap the closed shift. Its signed
  // expectation must include them, while retaining the deliberate 20 short.
  await finalizeMockCashShift(pg, rid, closedShift.id);
  // Our fee on every order the demo was paid for online, in the ledger the
  // month's ceiling reads — what the schema's backfill does once for real
  // restaurants. Taken, in the month each was paid.
  await pg.query(
    `insert into platform_fees (restaurant_id, period, cents, status, source, ref, stripe_payment_intent, charge_cents, created_at, settled_at)
     select o.restaurant_id, date_trunc('month', o.created_at at time zone 'utc')::date,
            round(o.platform_fee * 100)::integer, 'taken', 'order', 'order:' || o.id, o.stripe_payment_intent,
            nullif(round(o.total * 100)::integer, 0), o.created_at, o.created_at
       from orders o
      where o.restaurant_id = $1 and o.platform_fee > 0 and o.paid and o.status <> 'cancelled'
     on conflict (restaurant_id, ref) where ref is not null and status <> 'released' do nothing`,
    [rid],
  );

  // Who took each order, for the ticket's Mesero / Cajero line: the demo
  // waiter took the tables' rounds, the demo cashier rang the counter.
  await pg.query(
    `insert into order_takers (order_id, restaurant_id, taker_email)
     select id, restaurant_id, case when table_label is null then 'demo-cashier@tabletap.shop' else 'demo-waiter@tabletap.shop' end
       from orders where restaurant_id = $1 on conflict (order_id) do nothing`,
    [rid],
  );

  // The presentation gets two months of these from mock-history; here, two days
  // give the tips of a real shift to share.
  if (!FEED_DEMO) await seedDailyShifts(pg, rid, 2);
  // Every closed shift's tips, shared among its team: tip_splits, tip_split_shifts
  // and tip_split_shares.
  await shareMockTips(pg, rid);

  // The waitlist is on, with the QR that changes. In development three groups
  // are in line; the presentation starts empty, since names are deleted after
  // twelve hours (restaurant_waitlist_settings, waitlist_entries).
  await pg.query("insert into restaurant_waitlist_settings (restaurant_id, enabled) values ($1, true)", [rid]);
  if (!FEED_DEMO) {
    await pg.query(
      `insert into waitlist_entries (restaurant_id, token_hash, name, party_size, decided_by, created_at) values
         ($1, encode(sha256(convert_to(gen_random_uuid()::text, 'UTF8')), 'hex'), 'Mariana Ríos', 4, null, now() - interval '25 minutes'),
         ($1, null, 'Don Ernesto', 2, 'demo-waiter@tabletap.shop', now() - interval '14 minutes'),
         ($1, encode(sha256(convert_to(gen_random_uuid()::text, 'UTF8')), 'hex'), 'Familia Castañeda', 12, null, now() - interval '6 minutes')`,
      [rid],
    );
  }

  // Nothing seeded may have happened later than now. Orders from the future
  // filled the board and today's numbers for a morning before anybody saw
  // them; a seed that does it again stops here instead.
  const { rows: [ahead] } = await pg.query(
    `select (select count(*) from orders where restaurant_id = $1 and created_at > now())
          + (select count(*) from table_sessions where restaurant_id = $1 and (opened_at > now() or closed_at > now()))
          + (select count(*) from payments where restaurant_id = $1 and created_at > now()) as n`,
    [rid],
  );
  if (Number(ahead.n) > 0) throw new Error(`the demo seed wrote ${ahead.n} row(s) dated after now`);

  // The presentation charges IVA, already inside its prices as in Mexico: no
  // total moves, and its tickets carry the "IVA incluido" line. The gates' seed
  // stays at 0, the rate their figures were written for.
  if (FEED_DEMO) {
    await pg.query("update restaurants set tax_pct = 16, tax_show_breakdown = true where id = $1", [rid]);
    await pg.query("update orders set tax_pct = 16 where restaurant_id = $1", [rid]);
  }

  return {
    restaurantId: rid,
    tableId: tables[0].id,
    orders: orderRows.length,
    products: products.length,
  };
}
