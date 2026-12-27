// ============================================================================
// TableTap — what each role can reach
//
// Modules move between screens and who reaches them moves with them. This
// signs in as every real role — owner, manager, waiter, kitchen — and checks
// page by page and route by route that each sees and handles their own, no more.
//
//   pnpm roles          (dev)
//   pnpm roles --prod
// ============================================================================
import { join } from "node:path";
import { requireServer, retryFetch } from "./preflight.mjs";
import { DEV_URL } from "./dev-url.mjs";
import { apiInScope, pageInScope, reportScope } from "./gate-scope.mjs";
import { sessionCookieHeader } from "./session-cookie.mjs";
import { loginSecret } from "./login-secrets.mjs";
import { DEMO_SUPPORT_EMAIL } from "./demo-support-login.mjs";

const prod = process.argv.includes("--prod");
process.loadEnvFile(join(process.cwd(), prod ? ".env.production.local" : ".env.development.local"));
const password = loginSecret("DEMO_PASSWORD");
const BASE = prod
  ? (process.env.PROD_SITE_URL ?? "https://table-tap-star.vercel.app")
  : DEV_URL;

await requireServer(BASE, prod);

const { createClient } = await import("@supabase/supabase-js");
const admin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SECRET_KEY);

const ROLES = [
  { email: "demo@tabletap.shop", password, role: "owner" },
  { email: "demo-manager@tabletap.shop", password, role: "manager" },
  { email: "demo-waiter@tabletap.shop", password, role: "waiter" },
  { email: "demo-cashier@tabletap.shop", password, role: "cashier" },
  { email: "demo-kitchen@tabletap.shop", password, role: "kitchen" },
  { email: DEMO_SUPPORT_EMAIL, password, role: "support" },
];

// Page → who should be able to open it, and text ONLY that page prints.
//
// The HTTP status is no use here: Next's redirect() returns 200 with the
// target's HTML and no Location header, so a forbidden page answers 200 with
// somebody else's content. What tells them apart is what is inside — and the
// marker cannot be a label from the nav bar, which appears on all of them.
// which appears on all of them.
const OWNER = ["owner"];
const MANAGES = ["owner", "manager"];
const OWNER_ONLY = ["owner"];
const SERVES = ["owner", "manager", "waiter", "cashier"];
const ALL = ["owner", "manager", "waiter", "cashier", "kitchen"];

const PAGES = {
  "/dashboard/facturas": { allow: MANAGES, marker: 'id="invoice-requests"' },
  // Support's one screen; every other page sends it here (backlog 114).
  "/dashboard/support": { allow: ["support"], marker: "En orden de llegada" },
  // The kitchen opens it for the QR. Marked by its id: "Lista de espera" is a tab.
  "/dashboard/waitlist": { allow: ALL, marker: 'id="waitlist-page"' },
  "/dashboard/held-sales": { allow: MANAGES, marker: "Las ventas recibidas aquí están a salvo" },
  "/dashboard": { allow: MANAGES, marker: "Pedidos entrantes en vivo" },
  // "Activos" rather than a column heading: the board only renders "En
  // preparación" when something is in that column, so the check failed against
  // production for every role purely because the demo there has no live orders.
  // A marker that needs data is a marker that goes red on its own, and a false
  // red teaches people to ignore the real ones.
  "/dashboard/orders": { allow: ALL, marker: "Activos" },
  "/dashboard/bills": {
    allow: SERVES,
    marker: "Busca por mesa o código de pedido",
    // The activity log moved here from Staff. Owner only: the policy on
    // `user_logs` is `owns_restaurant`, so the manager was being shown the whole
    // module with zero rows. This list said MANAGES and passed, because it
    // checked the heading existed and not that the log had anything in it —
    // which is a different thing.
    sections: { "Actividad reciente": OWNER_ONLY },
  },
  "/dashboard/tables": { allow: MANAGES, marker: "Agregar mesa" },
  "/dashboard/analytics": {
    allow: MANAGES,
    marker: "Pedidos por hora del día",
    // History and ratings moved here from the orders board.
    sections: { "Busca por código": MANAGES, "Lo mejor calificado": MANAGES },
  },
  "/dashboard/promotions": { allow: MANAGES, marker: "Nuevo combo" },
  // The restaurant's private books: what each product costs and leaves.
  "/dashboard/costs": { allow: MANAGES, marker: "Comisión de cobro:" },
  // What was thrown away: the whole team records it.
  "/dashboard/waste": { allow: ALL, marker: "¿Qué se tiró?" },
  "/dashboard/loyalty": { allow: MANAGES, marker: "Buscar una tarjeta" },
  "/dashboard/settings": {
    allow: MANAGES,
    marker: "Guardar ajustes de impuesto",
    // Opening Settings is not permission to touch it all: identity and billing are the owner's.
    sections: { "Zona horaria": OWNER, "Pagos": OWNER },
  },
  "/dashboard/staff": { allow: OWNER, marker: "Accesos del equipo" },
  "/dashboard/plan": { allow: OWNER, marker: "Tu plan" },
  // The platform admin's console: every restaurant role bounces, the owner
  // too. A page nobody here may open passes on a marker it never prints, so
  // this one is also opened as the platform admin, below, who must see it.
  "/dashboard/admin": { allow: [], marker: "Dueño fundador" },
};

// Route → roles that should be able to use it.
//
// A write is probed with a body the route turns down only AFTER it has checked
// the role: nothing to mark, nothing to change, a code or an address in the
// wrong shape. What is measured is the role check,
// and nothing is ever written — here or on production. The bodies used to be
// real: `roles:prod` created a live 5% coupon, ZZZ-999, on the demo restaurant
// on 2026-09-10 and re-sent it on every run after; it would switch orders
// back on for a restaurant that had paused them, and it asked Supabase to
// invite an address at a stranger's domain. `passes` is the one answer an allowed role may get; any
// other, a 2xx above all, fails the run.
const ROUTES = [
  { m: "POST", p: "/api/menu/duplicate", body: {}, allow: MANAGES, passes: 400 },
  { m: "GET", p: "/api/pos/recover", allow: MANAGES },
  { m: "POST", p: "/api/pos/recover", body: {}, allow: MANAGES, passes: 400 },
  // Support decides card refunds up to the owner's limit (backlog 114).
  { m: "GET", p: "/api/order-refunds", allow: [...MANAGES, "support"] },
  { m: "POST", p: "/api/order-refunds", body: {}, allow: [...MANAGES, "support"], passes: 400 },
  { m: "GET", p: "/api/payment-attribution", allow: MANAGES },
  { m: "POST", p: "/api/payment-attribution", body: {}, allow: MANAGES, passes: 400 },
  { m: "GET", p: "/api/badges", allow: ALL },
  // The bell. Only the people who can order more stock are told a dish is
  // running out — the same line the table's RLS policy draws.
  { m: "GET", p: "/api/notifications", allow: MANAGES },
  { m: "POST", p: "/api/notifications", body: {}, allow: MANAGES, passes: 400 },
  { m: "GET", p: "/api/table-bill?tableId=", allow: SERVES, needsTable: true },
  // No field at all: answered ok before anything is written.
  { m: "POST", p: "/api/settings", body: {}, allow: MANAGES, passes: 200 },
  { m: "POST", p: "/api/saldo/settings", body: { enabled: false, caps: { max_load_cents: 1.5 }, key: "roles-probe-key" }, allow: OWNER, passes: 400 },
  { m: "POST", p: "/api/coupons", body: { code: "not a code", kind: "percent", value: 5 }, allow: MANAGES, passes: 400 },
  // Not an address at all, so nothing reaches Supabase. The probe was a real
  // address with an account — refused only because the account existed, and
  // sent to production's invite endpoint on every roles:prod run.
  { m: "POST", p: "/api/facturas/staff/transition", body: {}, allow: MANAGES, passes: 400 },
  { m: "POST", p: "/api/facturas/staff/match", body: {}, allow: MANAGES, passes: 400 },
  { m: "POST", p: "/api/facturas/staff/files", body: {}, allow: MANAGES, passes: 400 },
  { m: "GET", p: "/api/facturas/staff/export", allow: MANAGES, passes: 200 },
  { m: "GET", p: "/api/saldo/report?month=2026-12", allow: MANAGES, passes: 200 },
  { m: "POST", p: "/api/staff", body: { email: "not an address", role: "waiter" }, allow: OWNER, passes: 400 },
  // Customer accounts: everyone who takes money, never the kitchen. Every
  // write probe is refused on its shape — no name, no account, no amount — so
  // nothing is opened, charged or collected, here or on production.
  { m: "GET", p: "/api/accounts", allow: SERVES },
  { m: "POST", p: "/api/accounts", body: { name: " " }, allow: SERVES, passes: 400 },
  { m: "PATCH", p: "/api/accounts", body: {}, allow: SERVES, passes: 400 },
  { m: "POST", p: "/api/accounts/charge", body: {}, allow: SERVES, passes: 400 },
  { m: "POST", p: "/api/accounts/credit", body: {}, allow: MANAGES, passes: 400 },
  { m: "POST", p: "/api/accounts/settle", body: {}, allow: SERVES, passes: 400 },
  // The cash drawer: those who run it write its opening and withdrawals; only
  // a manager strikes one off. Refused on shape — no kind, no id — so nothing
  // is written, here or on production.
  { m: "POST", p: "/api/cash-drawer", body: {}, allow: ["owner", "manager", "cashier"], passes: 400 },
  // A station finishing its part: the people who move orders, never the floor.
  { m: "POST", p: "/api/orders/station", body: {}, allow: ["owner", "manager", "kitchen"], passes: 400 },
  { m: "DELETE", p: "/api/cash-drawer", body: {}, allow: MANAGES, passes: 400 },
  // A cashier's pending withdrawal is approved or rejected by a manager alone.
  { m: "PATCH", p: "/api/cash-drawer", body: {}, allow: MANAGES, passes: 400 },
  // Its shifts: opened, closed on a count, explained — by those who run it.
  { m: "POST", p: "/api/cash-shift", body: {}, allow: ["owner", "manager", "cashier"], passes: 400 },
  // The waitlist: the whole team shows its QR, the floor runs the list. Every
  // write probe is refused on its shape, before any group is touched.
  { m: "GET", p: "/api/waitlist/board", allow: ALL },
  { m: "POST", p: "/api/waitlist/board", body: {}, allow: SERVES, passes: 400 },
  { m: "PATCH", p: "/api/waitlist/board", body: {}, allow: SERVES, passes: 400 },
  { m: "DELETE", p: "/api/waitlist/board", body: {}, allow: SERVES, passes: 400 },
  // Tips: shared by an owner or manager, never by the people who receive them.
  { m: "POST", p: "/api/tip-split", body: {}, allow: MANAGES, passes: 400 },
  // Costs: owner and managers. Refused on shape — no unit, no id, no lines,
  // no rate — so no ingredient, recipe or rate is written anywhere.
  { m: "POST", p: "/api/costs/ingredients", body: {}, allow: MANAGES, passes: 400 },
  { m: "PATCH", p: "/api/costs/ingredients", body: {}, allow: MANAGES, passes: 400 },
  { m: "DELETE", p: "/api/costs/ingredients", body: {}, allow: MANAGES, passes: 400 },
  { m: "GET", p: "/api/costs/recipe", allow: MANAGES, passes: 400 },
  { m: "PUT", p: "/api/costs/recipe", body: {}, allow: MANAGES, passes: 400 },
  { m: "PATCH", p: "/api/costs/settings", body: {}, allow: MANAGES, passes: 400 },
  // Waste: anyone on the team records it, a manager takes it back; deliveries
  // and counts are the managers'. All refused on shape: nothing is written.
  { m: "POST", p: "/api/costs/waste", body: {}, allow: ALL, passes: 400 },
  { m: "DELETE", p: "/api/costs/waste", body: {}, allow: MANAGES, passes: 400 },
  { m: "POST", p: "/api/costs/purchases", body: {}, allow: MANAGES, passes: 400 },
  { m: "PATCH", p: "/api/products", body: {}, allow: MANAGES, passes: 400 },
  { m: "POST", p: "/api/products", body: {}, allow: MANAGES, passes: 400 },
  // Clears only the caller's own menu cache: nothing is written, so it runs for real.
  { m: "POST", p: "/api/menu/refresh", body: {}, allow: MANAGES, passes: 200 },
  { m: "POST", p: "/api/costs/counts", body: {}, allow: MANAGES, passes: 400 },
  // The terminal's deposits: the owner's and the managers'. Refused on shape —
  // no day, no number of days — so nothing is marked or changed anywhere.
  { m: "POST", p: "/api/terminal/deposits", body: {}, allow: MANAGES, passes: 400 },
  { m: "DELETE", p: "/api/terminal/deposits", body: {}, allow: MANAGES, passes: 400 },
  { m: "PATCH", p: "/api/terminal/deposits", body: {}, allow: MANAGES, passes: 400 },
  // What that console calls — moving a restaurant between plans, deleting
  // one, managing any login — is the platform admin's alone. Each checks who
  // is asking first and answers the platform admin 400 for an empty body.
  { m: "GET", p: "/api/admin/audit", allow: [], passes: 200 },
  { m: "PATCH", p: "/api/admin/restaurants", body: {}, allow: [], passes: 400 },
  { m: "DELETE", p: "/api/admin/restaurants", body: {}, allow: [], passes: 400 },
  { m: "PATCH", p: "/api/admin/restaurants/saldo-cases", body: {}, allow: [], passes: 400 },
  { m: "POST", p: "/api/admin/users", body: {}, allow: [], passes: 400 },
  { m: "PATCH", p: "/api/admin/users", body: {}, allow: [], passes: 400 },
  { m: "DELETE", p: "/api/admin/users", body: {}, allow: [], passes: 400 },
];

let failed = 0;
const ok = m => console.log(`    ok       ${m}`);
const bad = m => { failed++; console.log(`    WRONG    ${m}`); };

const { data: restaurant } = await admin
  .from("restaurants").select("id").eq("name", "Demo Bistro").maybeSingle();
const { data: table } = await admin
  .from("restaurant_tables").select("id").eq("restaurant_id", restaurant.id).limit(1).maybeSingle();

console.log(`\nRoles — ${prod ? "production" : "development"}\n`);

for (const who of ROLES) {
  const auth = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY);
  const { data, error } = await auth.auth.signInWithPassword({ email: who.email, password: who.password });
  if (error) { console.log(`  ${who.role}: could not sign in (${error.message})`); failed++; continue; }
  const cookie = sessionCookieHeader(data.session, process.env.NEXT_PUBLIC_SUPABASE_URL);
  console.log(`  ${who.role} (${who.email})`);

  for (const [path, { allow, marker }] of Object.entries(PAGES)) {
    if (!pageInScope(path)) continue;
    const res = await retryFetch(
      BASE + path,
      { headers: { cookie, "accept-language": "es-MX" } },
      BASE,
    );
    const html = res.status === 200 ? await res.text() : "";
    const reached = html.includes(marker);
    const may = allow.includes(who.role);
    if (reached === may) ok(`${may ? "opens" : "bounces from"} ${path}`);
    else bad(`${path}: ${reached ? "opened it" : "did not open it"} and ${may ? "should have" : "should not have"}`);

    // Reaching the page says nothing about what is inside it. Every module that
    // moved screens is checked here, as the role that opened it.
    for (const [text, roles] of Object.entries(reached && may ? (PAGES[path].sections ?? {}) : {})) {
      const sees = html.includes(text);
      const should = roles.includes(who.role);
      if (sees === should) ok(`${sees ? "sees" : "does not see"} «${text}» on ${path}`);
      else bad(`${path}: ${sees ? "sees" : "does not see"} «${text}» and ${should ? "should have" : "should not have"}`);
    }
  }

  for (const r of ROUTES) {
    const path = r.needsTable ? r.p + table.id : r.p;
    if (!apiInScope(path)) continue;
    const res = await retryFetch(
      BASE + path,
      {
        method: r.m,
        headers: { "Content-Type": "application/json", cookie },
        body: r.body ? JSON.stringify(r.body) : undefined,
      },
      BASE,
    );
    const may = r.allow.includes(who.role);
    const refused = res.status === 401 || res.status === 403;
    if (may && refused) bad(`${r.m} ${r.p.split("?")[0]} refused it (${res.status}) and should have allowed it`);
    else if (!may && !refused) bad(`${r.m} ${r.p.split("?")[0]} let it through (${res.status})`);
    else if (may && r.passes && res.status !== r.passes) {
      bad(`${r.m} ${r.p.split("?")[0]} answered ${res.status}, not ${r.passes} — the probe may have written`);
    } else ok(`${may ? "can" : "cannot"} ${r.m} ${r.p.split("?")[0]}`);
  }
  console.log("");
}

reportScope("roles");
// The console's marker, seen by the one person who may open it. Without this
// every bounce above would pass on a page that had stopped printing it.
if (pageInScope("/dashboard/admin")) {
  const email = process.env.PLATFORM_ADMIN_EMAIL ?? "admin@tabletap.shop";
  const password = process.env.PLATFORM_ADMIN_PASSWORD;
  console.log(`  platform admin (${email})`);
  if (!password) bad("could not check the console's marker: PLATFORM_ADMIN_PASSWORD is not set");
  else {
    const auth = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY);
    const { data, error } = await auth.auth.signInWithPassword({ email, password });
    if (error) bad(`could not sign in to check the console's marker (${error.message})`);
    else {
      const cookie = sessionCookieHeader(data.session, process.env.NEXT_PUBLIC_SUPABASE_URL);
      const res = await retryFetch(BASE + "/dashboard/admin", { headers: { cookie, "accept-language": "es-MX" } }, BASE);
      const html = res.status === 200 ? await res.text() : "";
      // With two-step verification on, a password-only sign-in must be asked
      // for the code — and refused by the admin API — instead of the console.
      if (html.includes("Escribe tu código")) {
        ok("the platform admin is asked for the two-step code before the console");
        const api = await retryFetch(BASE + "/api/admin/audit", { headers: { cookie } }, BASE);
        if (api.status === 403) ok("the admin API refuses a password-only session (403)");
        else bad(`/api/admin/audit answered ${api.status} to a password-only session; expected 403`);
      } else {
      if (html.includes(PAGES["/dashboard/admin"].marker)) ok("opens /dashboard/admin, and sees its marker");
      else bad("/dashboard/admin: the platform admin does not see «" + PAGES["/dashboard/admin"].marker + "» — every bounce above proves nothing");
      // The read-only owner view, opened from the console's first restaurant.
      // Each visit writes an audit row, so this check leaves one behind on
      // purpose: that row is the feature.
      const view = html.match(/\/dashboard\/admin\/restaurants\/[0-9a-f-]{36}/)?.[0];
      if (!view) bad("/dashboard/admin offers no «Ver como dueño» link");
      else {
        const page = await retryFetch(BASE + view, { headers: { cookie, "accept-language": "es-MX" } }, BASE);
        const body = page.status === 200 ? await page.text() : "";
        if (body.includes("Vista de solo lectura")) ok("opens the read-only owner view");
        else bad(`${view}: the platform admin does not see the read-only owner view (${page.status})`);
      }
      }
    }
  }
  console.log("");
}

console.log(failed === 0 ? "Each role sees and handles its own.\n" : `${failed} PROBLEM(S).\n`);
process.exit(failed === 0 ? 0 : 1);
