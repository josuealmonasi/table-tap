import { splitScreenFixture } from "./split-slot-screens.mjs";
import { memberFixture, forgetBrowserMember } from "./table-member-fixture.mjs";
// ============================================================================
// TableTap — does the screen promise something the system cannot deliver?
//
// The class of bug the user found three times running, and always before we
// did:
//
//   · the activity log rendered in full for a manager the database gave zero rows
//   · the cart said "pay now by card" with no card button on screen
//   · a switch that was on did not do what its label said
//
// All the same shape: the interface asserts one thing and the data layer
// another. Nothing caught it because each half, on its own, is fine.
//
// This opens every screen as every role and looks for modules that show their
// controls — a search box, sort buttons — with nothing behind them and no word
// about being empty. An empty module that says so is an answer; one that stays
// silent is a broken screen.
//
//   pnpm promises
//   pnpm promises --prod   (the sweeps only: every state writes, see below)
// ============================================================================
import { join } from "node:path";
import { chromium } from "playwright";
import { createClient } from "@supabase/supabase-js";
import { CREW } from "./layout-paths.mjs";
import { AUDIT, REFUSAL, STATES } from "./promise-cases.mjs";
import { requireServer, warm } from "./preflight.mjs";
import { holdWrites } from "./hold-writes.mjs";
import { DEV_URL } from "./dev-url.mjs";
import { pageInScope, reportScope } from "./gate-scope.mjs";
import { skippedOnPurpose } from "./browser-fixtures.mjs";
import { sessionCookie } from "./session-cookie.mjs";
import { ready, trackData } from "./browser-ready.mjs";
import { loginSecret } from "./login-secrets.mjs";

const prod = process.argv.includes("--prod");
process.loadEnvFile(join(process.cwd(), prod ? ".env.production.local" : ".env.development.local"));
const demo = loginSecret("DEMO_PASSWORD");
const BASE = prod
  ? (process.env.PROD_SITE_URL ?? "https://table-tap-star.vercel.app")
  : DEV_URL;

await requireServer(BASE);

let failed = 0;
const ok = m => console.log(`    ok       ${m}`);
const bad = m => { failed++; console.log(`    GAP      ${m}`); };
const pathOf = path => new URL(path, BASE).pathname;
// The dashboard links a person can see, by path.
const DASHBOARD_LINKS = `[...new Set([...document.querySelectorAll('a[href^="/dashboard"]')]
  .filter(a => a.offsetParent).map(a => new URL(a.href).pathname))]`;

const admin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SECRET_KEY);
// A sign-in that fails must stop the sweep. It used to go on with a cookie
// holding the word "null": every page redirected to the login screen, the
// login screen offers nothing to search, and nine of a manager's screens
// printed ok without one of them being seen. It took a network blip to show.
const cookieFor = async (email, password = demo) => {
  const auth = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY);
  const { data, error } = await auth.auth.signInWithPassword({ email, password });
  if (error || !data?.session) throw new Error(`could not sign in as ${email}: ${error?.message ?? "no session"}`);
  return { ...sessionCookie(data.session, process.env.NEXT_PUBLIC_SUPABASE_URL), url: BASE };
};

const { data: restaurant } = await admin
  .from("restaurants").select("id").eq("name", "Demo Bistro").maybeSingle();
// The table a diner arrives at: one nobody is eating at, so the menu is judged
// as a party sitting down sees it. Strangers at somebody else's meal are shown
// less on purpose (they wait to be let in), and an unordered pick landed on an
// occupied table, so the visit card on the menu read as taken away. Ordered,
// so every run judges the same table.
const { data: tables } = await admin
  .from("restaurant_tables").select("id, label").eq("restaurant_id", restaurant.id).order("label");
const { data: seated } = await admin
  .from("table_sessions").select("table_id").eq("restaurant_id", restaurant.id).is("closed_at", null);
const busy = new Set((seated ?? []).map(s => s.table_id));
const table = (tables ?? []).find(t => !busy.has(t.id)) ?? (tables ?? [])[0] ?? null;

// Compile every route this sweep opens, before it opens any of them. In
// development Next builds a route the first time anything asks for it, and a
// cold one can take longer than Playwright will wait — the sweep then reports a
// perfectly good screen as unreachable. Three gate runs and one wrong diagnosis
// went that way before this existed.
if (!prod) {
  await warm(BASE, [
    ...CREW.flatMap(r => r.pages ?? []),
    ...STATES.flatMap(c => (typeof c.path === "string" ? [c.path] : [])),
    `/r/${restaurant.id}`,
    `/r/${restaurant.id}/t/${table.id}`,
  ]);
}

const browser = await chromium.launch();

// Against production the sweeps must change nothing: every write a page sends
// is answered in the browser (see hold-writes.mjs) and listed at the end.
const held = [];
async function newContext(options) {
  const ctx = await browser.newContext(options);
  if (prod) await holdWrites(ctx, held);
  const close = ctx.close.bind(ctx);
  ctx.close = async options => {
    try { if (!prod) await forgetBrowserMember(ctx, admin); }
    finally { await close(options); }
  };
  return ctx;
}
console.log(`\nPromises — ${prod ? "production" : "development"}\n`);

for (const who of CREW) {
  console.log(`  ${who.role}\n`);
  // The platform admin's password is not the demo one. This used to sign in
  // with the demo password regardless, fail, and check the admin screen signed out on
  // every run there has been — reported ok each time.
  const password = who.passwordEnv ? process.env[who.passwordEnv] : undefined;
  // Missing, it is a gap, not a skip: a skip prints and passes (audit L, 9).
  if (who.passwordEnv && !password) {
    if (skippedOnPurpose(who.role)) console.log(`    –        ${who.passwordEnv} is not set — skipped (GATE_SKIP_ROLES)\n`);
    else bad(`${who.role}: ${who.passwordEnv} is not set, so none of its screens were checked`);
    continue;
  }
  const ctx = await newContext({ viewport: { width: 1280, height: 900 } });
  await ctx.addCookies([await cookieFor(who.email, password), { name: "tt-locale", value: "es", url: BASE }]);
  const linked = new Set();
  for (const path of who.pages) {
    if (!pageInScope(path)) continue;
    const tab = await ctx.newPage();
    const pending = trackData(tab);
    try {
      await tab.goto(BASE + path, { waitUntil: "networkidle" });
      // Modules that read from the browser take a moment longer than the page.
      // Wait for their data and layout, so a slow read cannot pass as empty.
      await ready(tab, { pending });
      // A page that sent this role elsewhere was being judged as the page it
      // landed on, and printed ok under the name of one nobody saw.
      const landed = new URL(tab.url()).pathname;
      if (landed !== pathOf(path)) {
        bad(`${path} · sends ${who.role} to ${landed}`);
        continue;
      }
      for (const href of await tab.evaluate(DASHBOARD_LINKS)) linked.add(href);
      const holes = await tab.evaluate(AUDIT);
      if (holes.length === 0) ok(`${path}`);
      else for (const h of holes) {
        bad(`${path} · «${h.title}» offers search or sort with nothing to search, and does not say so`);
      }
    } catch (e) {
      bad(`${path} · could not be checked (${e.message.slice(0, 60)})`);
    } finally {
      await tab.close();
    }
  }
  // Every link this role was shown opens for this role. The lock on a locked
  // screen offered a manager "Ver planes" — the owner's page, which sends
  // anyone else back to the dashboard with no word why. /dashboard itself is
  // home, which by design lands each role on its own screen.
  const unvisited = [...linked].filter(h => h !== "/dashboard" && !who.pages.some(p => pathOf(p) === h));
  for (const href of unvisited) {
    const tab = await ctx.newPage();
    try {
      await tab.goto(BASE + href, { waitUntil: "networkidle" });
      await tab.waitForTimeout(1200);
      const landed = new URL(tab.url()).pathname;
      if (landed === href) ok(`link to ${href} opens`);
      else bad(`a link to ${href} is shown to ${who.role}, and sends them to ${landed}`);
    } catch (e) {
      bad(`link to ${href} · could not be checked (${e.message.slice(0, 60)})`);
    } finally {
      await tab.close();
    }
  }
  await ctx.close();
  console.log("");
}

// The diner, who loses most when a screen promises more than it has.
const guest = await newContext({ viewport: { width: 390, height: 844 } });
await guest.addCookies([{ name: "tt-locale", value: "es", url: BASE }]);
console.log("  diner\n");
for (const [name, path] of [
  ["general QR", `/r/${restaurant.id}`],
  ["table QR", `/r/${restaurant.id}/t/${table.id}`],
]) {
  if (!pageInScope(path)) continue;
  const tab = await guest.newPage();
  const pending = trackData(tab);
  await tab.goto(BASE + path, { waitUntil: "networkidle" });
  await ready(tab, { pending });
  const holes = await tab.evaluate(AUDIT);
  if (holes.length === 0) ok(name);
  else for (const h of holes) bad(`${name} · «${h.title}» offers search or sort with nothing to search`);
  await tab.close();
}
await guest.close();

async function finish() {
  await browser.close();
  if (held.length) {
    console.log(`  Held ${held.length} write(s) the pages tried to send; none reached the server:`);
    for (const w of [...new Set(held)]) console.log(`    ${w}`);
    console.log("");
  }
  reportScope("promises");
  console.log(failed === 0 ? "\nNo screen promises more than it has.\n" : `\n${failed} GAP(S) — review one by one.\n`);
  process.exit(failed === 0 ? 0 : 1);
}

// ── States ─────────────────────────────────────────────────────────────────
//
// Each case changes one thing, looks, and hands back whatever it touched. A
// check that leaves the demo switched off is a check that looks like a bug
// tomorrow, so the restore runs whether the case passed, failed or threw.
//
// Never against production. Every state rewrites the restaurant it looks at —
// its plan, its Stripe account, whether it takes orders — and some plant a
// paid order or a table's bill. There that restaurant is live: a run killed
// halfway would leave it locked, or sending diners to a Stripe account that
// does not exist, with a probe sitting in its takings. The sweeps above only
// read, and they did run.
if (prod) {
  console.log("\n  states\n\n    –        not run against production: every one rewrites the live restaurant");
  await finish();
}
const { data: full } = await admin.from("restaurants").select("*").eq("id", restaurant.id).single();
const { data: menuRows } = await admin.from("menus").select("id, active").eq("restaurant_id", restaurant.id);
const { data: loyaltyProgram } = await admin
  .from("loyalty_programs").select("active").eq("restaurant_id", restaurant.id).maybeSingle();
const { data: pickupSettings } = await admin.from("restaurant_pickup_settings").select("*")
  .eq("restaurant_id", restaurant.id).maybeSingle();
const ctx = { restaurantId: restaurant.id, tableId: table.id };

const RESTORED = {
  accepting_orders: full.accepting_orders,
  plan: full.plan,
  plan_status: full.plan_status,
  stripe_account_id: full.stripe_account_id,
  stripe_charges_enabled: full.stripe_charges_enabled,
};

async function restoreOnce() {
  const left = [];
  const { error } = await admin.from("restaurants").update(RESTORED).eq("id", restaurant.id);
  if (error) left.push(`the restaurant: ${error.message}`);
  for (const m of menuRows ?? []) {
    const { error: menuError } = await admin.from("menus").update({ active: m.active }).eq("id", m.id);
    if (menuError) left.push(`menu ${m.id}: ${menuError.message}`);
  }
  if (loyaltyProgram) {
    const { error: cardError } = await admin.from("loyalty_programs")
      .update({ active: loyaltyProgram.active }).eq("restaurant_id", restaurant.id);
    if (cardError) left.push(`the visit card: ${cardError.message}`);
  }
  if (pickupSettings) {
    const { error: pickupError } = await admin.from("restaurant_pickup_settings")
      .upsert(pickupSettings, { onConflict: "restaurant_id" });
    if (pickupError) left.push(`pickup settings: ${pickupError.message}`);
  }
  // Read back: an update that never reached the database returns no row and,
  // through some failures, no error either.
  const [{ data: now }, { data: card }] = await Promise.all([
    admin.from("restaurants").select(Object.keys(RESTORED).join(", ")).eq("id", restaurant.id).maybeSingle(),
    admin.from("loyalty_programs").select("active").eq("restaurant_id", restaurant.id).maybeSingle(),
  ]);
  for (const [key, value] of Object.entries(RESTORED)) {
    if (!now || now[key] !== value) left.push(`${key} is ${now?.[key]}, not ${value}`);
  }
  if (loyaltyProgram && card?.active !== loyaltyProgram.active) left.push(`the visit card is ${card?.active ? "on" : "off"}`);
  return left;
}

/**
 * Puts the demo back, and makes sure it is back. A restore that ran while the
 * database could not be reached left the visit card switched off on
 * 2026-10-17, and the next run reported three screens as broken that were
 * fine. So it is tried again for half a minute, read back, and if the demo is
 * still not as it was, the run says exactly what was left and fails.
 */
async function restore() {
  let left = [];
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      left = await restoreOnce();
    } catch (e) {
      left = [e.message];
    }
    if (left.length === 0) return;
    await new Promise(resolve => setTimeout(resolve, 5000));
  }
  bad(`the demo was LEFT CHANGED (${left.join("; ")}) — run \`pnpm db:mock\` before the next gate`);
}

/** A throwaway counter order, for the cases that need one to look at. */
async function withCounterOrder(run) {
  const MARK = "promise-audit";
  const { data: dish } = await admin.from("menu_items")
    .select("id, name, emoji, price").eq("restaurant_id", restaurant.id)
    .eq("is_addon", false).eq("available", true).limit(1).single();
  const { data: order } = await admin.from("orders").insert({
    restaurant_id: restaurant.id, table_id: null, table_label: null,
    currency: restaurant.currency ?? "MXN",
    items: [{ itemId: dish.id, name: dish.name, emoji: dish.emoji ?? "\u{1F37D}", price: Number(dish.price), qty: 1, mods: {} }],
    subtotal: Number(dish.price), total: Number(dish.price), discount: 0,
    service_fee: 0, tip: 0, tax_pct: 0, status: "ready", paid: true, note: MARK,
  }).select("id").single();
  try {
    return await run(order.id);
  } finally {
    await admin.from("orders").delete().eq("note", MARK);
  }
}

/**
 * A throwaway unpaid order on a table the diners own, so there is a bill to
 * open — and it is THEIR bill.
 *
 * The table is chosen rather than taken: the demo seats a waiter at one, and a
 * bill a waiter opened says so instead of whatever the case came to look at.
 * That is not a finding, it is the wrong table — so the run picks one nobody
 * is sitting at, and says so loudly if there is none rather than measuring the
 * wrong screen.
 */
async function withTableBill(run, frozen = false, context) {
  const MARK = "promise-audit-bill";
  const { data: dish } = await admin.from("menu_items")
    .select("id, name, emoji, price").eq("restaurant_id", restaurant.id)
    .eq("is_addon", false).eq("available", true).limit(1).single();
  const { data: tables } = await admin.from("restaurant_tables")
    .select("id, label").eq("restaurant_id", restaurant.id).order("label");
  const { data: seated } = await admin.from("table_sessions")
    .select("table_id").eq("restaurant_id", restaurant.id).is("closed_at", null);
  const taken = new Set((seated ?? []).map(s => s.table_id));
  const free = (tables ?? []).find(t => !taken.has(t.id));
  if (!free) {
    bad("no card reader · the bill — every table is seated, so nothing was checked");
    return;
  }
  // With a sitting, because a diner is only ever shown the orders on the
  // table's OPEN one — a loose order on an empty table is invisible to them,
  // and the sweep saw a menu with no bill button on it.
  const { data: sitting } = await admin.from("table_sessions")
    .insert({ restaurant_id: restaurant.id, table_id: free.id })
    .select("id").single();
  await admin.from("orders").insert({
    restaurant_id: restaurant.id, table_id: free.id, table_label: free.label,
    session_id: sitting.id,
    currency: restaurant.currency ?? "MXN",
    items: [{ itemId: dish.id, name: dish.name, emoji: dish.emoji ?? "\u{1F37D}", price: Number(dish.price), qty: 1, mods: {} }],
    subtotal: Number(dish.price), total: Number(dish.price), discount: 0,
    service_fee: 0, tip: 0, tax_pct: 0, status: "received", paid: false, note: MARK,
  });
  // Some cases need the table mid-split, frozen, with this phone holding no
  // share in it — which is what a third diner sees when two of them halved it.
  let split = null;
  if (frozen) {
    const { data: made } = await admin.from("bill_splits").insert({
      restaurant_id: restaurant.id, session_id: sitting.id, shares: 2,
      status: "locked", amount: Number(dish.price), proposed_by: "promise-a",
      locked_at: new Date().toISOString(),
    }).select("id").single();
    split = made.id;
    await admin.from("bill_split_claims").insert([
      { split_id: split, share_no: 0, diner: "promise-a", amount: Number(dish.price) / 2 },
      { split_id: split, share_no: 1, diner: "promise-b", amount: Number(dish.price) / 2 },
    ]);
  }

  const phones = memberFixture(admin, restaurant.id);
  try {
    const cookie = await phones.cookieFor("/api/bill", {
      restaurantId: restaurant.id, tableId: free.id, sessionId: sitting.id,
    });
    await context.addCookies([{ name: "tt-table-member", value: cookie.split("=")[1], url: BASE, httpOnly: true, sameSite: "Lax" }]);
    return await run(free);
  } finally {
    await phones.cleanup();
    if (split) {
      await admin.from("bill_split_claims").delete().eq("split_id", split);
      await admin.from("bill_splits").delete().eq("id", split);
    }
    await admin.from("orders").delete().eq("note", MARK);
    await admin.from("table_sessions").delete().eq("id", sitting.id);
  }
}

// The logins a state can open its screen as. The owner sees the dashboard at
// desk width; a kitchen login is the phone or tablet at the pass.
const SIGNS_IN = {
  owner: CREW[0].email,
  manager: CREW.find(c => c.role === "manager").email,
  kitchen: CREW.find(c => c.role === "kitchen").email,
};
// A control's name: its text, or the title or label an icon button carries.
const NAME_OF = `(b => b.innerText.trim() || b.title || b.getAttribute("aria-label") || "")`;
// What a person would press: buttons, links drawn as buttons, and anything
// that says it is a button — a dish or a combo on the menu is a card that
// opens when tapped.
const CONTROLS = "button, a.tt-btn, [role=button]";

/**
 * The screen a state is judged on, worked out without flipping anything, or
 * null when it cannot be — and then the state runs.
 */
async function screenOf(state) {
  if (state.as === "tracker") return "/order/_";
  if (state.as === "bill") return "/r/_/t/_";
  if (typeof state.path !== "function") return state.path ?? "/r/_/t/_";
  try { return (await state.path(admin, ctx)) ?? "/r/_/t/_"; } catch { return null; }
}

console.log("\n  states\n");
for (const state of STATES) {
  // A scoped run flips only the states whose screen this change can reach.
  const screen = await screenOf(state);
  if (screen !== null && !pageInScope(screen)) continue;
  // What the phone already remembers, worked out before `apply` changes the
  // menu it is worked out from — a sold-out case must remember the dish that
  // is about to sell out, not whichever one is left.
  const storage = state.storage ? await state.storage(admin, ctx) : null;
  await state.apply?.(admin, ctx);
  const size = state.as === "owner" ? { width: 1280, height: 900 } : { width: 390, height: 844 };
  const context = await newContext({ viewport: size });
  const cookies = [{ name: "tt-locale", value: "es", url: BASE }];
  const login = SIGNS_IN[state.as];
  if (login) cookies.push(await cookieFor(login));
  await context.addCookies(cookies);
  if (storage) {
    await context.addInitScript(entries => {
      for (const [k, v] of entries) localStorage.setItem(k, v);
    }, Object.entries(storage));
  }

  // A control's text, matched against what is actually on screen. A link
  // drawn as a button is a control to whoever presses it: "Ver planes" was an
  // <a>, so a manager was offered the owner's plan page and nothing saw it.
  const visible = (tab, re) => tab.evaluate(
    `[...document.querySelectorAll(${JSON.stringify(CONTROLS)})].filter(b => b.offsetParent && ${re}.test(${NAME_OF}(b))).length`);

  const visit = async path => {
    const tab = await context.newPage();
    // A route answered the way a busy server answers it. Counted: a screen that
    // never asked would otherwise pass for one that survived the refusal.
    let refused = 0;
    const refuse = () => tab.route(state.refuse.url, route => {
      refused++;
      return route.fulfill({
        status: 429,
        contentType: "application/json",
        body: JSON.stringify({ error: REFUSAL.es }),
      });
    });
    try {
      if (state.refuse && !state.refuse.afterOpen) await refuse();
      await tab.goto(BASE + path, { waitUntil: "networkidle" });
      if (state.prepareCart) {
        const add = tab.locator("button[aria-label^='Agregar ']").first();
        await add.waitFor({ state: "visible", timeout: 10000 });
        await add.click();
        await tab.waitForTimeout(300);
        await tab.evaluate(`(()=>{const b=[...document.querySelectorAll('button')].find(x=>/Agregar al carrito|Add to (cart|order)/i.test(x.textContent)); if(b) b.click();})()`);
        await tab.locator(".tt-fab").click();
      }
      // Wait for what the case is about, not for a number of milliseconds. A
      // fixed 1.7s was usually enough; on a slow compile the plan lock arrived
      // after it, and "free plan · promotions" failed as "shows nothing and
      // explains nothing" — a red gate over nothing, then green on a rerun,
      // which is how a gate teaches people to ignore it. A screen that truly
      // never says it still fails, ten seconds later.
      // Thirty seconds, as every other readiness wait in the gates: a bill
      // read that took nine on a slow server read as a screen that had hidden
      // its working button (cross-review of S23). It stops as soon as it sees.
      const deadline = Date.now() + 30000;
      while (Date.now() < deadline) {
        const text = await tab.evaluate("document.body.innerText");
        // The most specific signal first. The words a case looks for can be on
        // the page before the page is — "Cuentas" is in the navigation while
        // the bills still load — so a control is the better sign it is there.
        const ready = state.open
          ? (await visible(tab, state.open)) > 0
          : state.keeps
            ? (await visible(tab, state.keeps)) > 0
            : state.says.test(text);
        if (ready) break;
        await tab.waitForTimeout(250);
      }
      // A breath, so a control that renders just after the text is counted.
      await tab.waitForTimeout(600);

      // Some of these live behind a button. Opening it here rather than
      // assuming the page shows everything: the bill is a dialog, and a dialog
      // is exactly where nobody looks until a diner is sitting in front of it.
      if (state.open) {
        if (await visible(tab, state.open) === 0) {
          bad(`${state.name} — nothing on the page opens it, so nothing was checked`);
          await tab.close();
          return;
        }
        await tab.evaluate(
          `[...document.querySelectorAll(${JSON.stringify(CONTROLS)})].find(b => b.offsetParent && ${state.open}.test(${NAME_OF}(b))).click()`);

        // Wait for what opened, not for a number of milliseconds. A dialog
        // that takes 1.3s on a slow compile made this case report the screen
        // as having hidden its own working button — a red gate over nothing,
        // which is how a gate teaches people to ignore it.
        // And for what it says: the bill shows "pay at the table" while it is
        // still checking whether the table is dividing it, and judging then
        // read a screen mid-load as one that explains nothing (#574's gates).
        // A screen that never says it still fails, thirty seconds later.
        const deadline = Date.now() + 30000;
        while (Date.now() < deadline) {
          const opened = state.keeps
            ? (await visible(tab, state.keeps)) > 0
            : (await tab.evaluate(`document.querySelectorAll("dialog[open],[role=dialog]").length`)) > 0;
          const ready = opened && (!state.says || state.says.test(await tab.evaluate("document.body.innerText")));
          if (ready) break;
          await tab.waitForTimeout(250);
        }
        // A breath, so a control that renders just after its neighbour is
        // still counted by `offers`.
        await tab.waitForTimeout(600);
      }

      // Refused only once the screen is up, so it is the NEXT read that fails:
      // what was already on screen is what is being tested.
      if (state.refuse?.afterOpen) {
        await refuse();
        await tab.waitForTimeout(state.refuse.wait);
      }
      if (state.refuse && refused === 0) {
        bad(`${state.name} — nothing asked for ${state.refuse.url}, so nothing was checked`);
        await tab.close();
        return;
      }

      const text = await tab.evaluate("document.body.innerText");
      const offered = state.offers ? await visible(tab, state.offers) > 0 : false;
      // What must survive. Without it, a screen that hid everything — the
      // refused control and the working one together — would pass for honest.
      const kept = state.keeps ? await visible(tab, state.keeps) > 0 : true;
      const required = !state.requiresSelector || await tab.locator(state.requiresSelector).count() > 0;
      const forbidden = state.forbidsSelector && await tab.locator(state.forbidsSelector).count() > 0;
      if (!required || forbidden) bad(`${state.name} — does not offer only the free parts`);
      else if (offered) bad(`${state.name} — offers a control the system refuses`);
      else if (!kept) bad(`${state.name} — took away the one thing that still works`);
      else if (state.says.test(text)) ok(`${state.name} — the screen says so`);
      else bad(`${state.name} — the screen shows nothing and explains nothing`);
    } catch (e) {
      bad(`${state.name} — could not be checked (${e.message.slice(0, 45)})`);
    }
    await tab.close();
  };

  try {
    if (state.splitSlots || state.unsplitBill) {
      const fixture = await splitScreenFixture(admin, restaurant.id, !state.unsplitBill);
      try { await visit(`/dashboard/bills?order=${fixture.orderId}`); }
      finally { await fixture.cleanup(); }
    } else if (state.as === "tracker") await withCounterOrder(id => visit(`/order/${id}`));
    else if (state.as === "bill") {
      await withTableBill(free => visit(`/r/${restaurant.id}/t/${free.id}`), state.frozen, context);
    } else {
      // A path can depend on the data — a visit card's page needs a card's code.
      const path = typeof state.path === "function" ? await state.path(admin, ctx) : state.path;
      await visit(path ?? `/r/${restaurant.id}/t/${table.id}`);
    }
  } finally {
    await context.close();
    await state.undo?.(admin, ctx);
    await restore();
  }
}

await finish();
