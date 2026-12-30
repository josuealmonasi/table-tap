// ============================================================================
// TableTap — RLS and API access check
//
// Asks the database and the running app the only questions that matter:
//   · can the key that ships to every diner's phone read what it must not?
//   · can a signed-in restaurant reach another restaurant's data?
//   · can anyone but the server call the privileged functions?
//   · do the API routes refuse a caller with no session, and a caller from
//     the wrong restaurant?
//
//   pnpm rls            (dev, and the app on DEV_URL, localhost:3000 by default)
//
// Never against production. The cases plant a neighbour to attack, and the
// ones that ask whether a write is refused would, the day one is not, settle a
// real restaurant's table or delete one of its rows. `rls:audit:prod` reads
// production's own policies and grants instead.
// ============================================================================
import { join } from "node:path";
import { createClient } from "@supabase/supabase-js";
import { checkKitchenMoney } from "./rls-kitchen.mjs";
import { plantNeighbour } from "./rls-fixture.mjs";
import { refuseProduction, watchDevWorker } from "./preflight.mjs";
import { DEV_URL } from "./dev-url.mjs";
import { everyLogin } from "./logins.mjs";
import { sessionCookieHeader } from "./session-cookie.mjs";
import { loginSecret } from "./login-secrets.mjs";
import { DEMO_SUPPORT_EMAIL } from "./demo-support-login.mjs";

refuseProduction("rls", "it plants rows, and asks for writes on a real restaurant that must be refused");
process.loadEnvFile(join(process.cwd(), ".env.development.local"));
const demo = loginSecret("DEMO_PASSWORD");
const test = loginSecret("TEST_PASSWORD");
const BASE = DEV_URL;
watchDevWorker(BASE);

const anon = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL,
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
);
const admin = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL,
  process.env.SUPABASE_SECRET_KEY,
);

let failed = 0;
const ok = m => console.log(`  ok       ${m}`);
const bad = m => { failed++; console.log(`  LEAK     ${m}`); };

function verdict(label, { data, error }) {
  // A refusal is either an error or an empty result — both mean "you saw nothing".
  if (error || !data || data.length === 0) ok(label);
  else bad(`${label} — returned ${data.length} row(s)`);
}

console.log("\nRLS check — development\n");

// ── 1. The publishable key, which ships to every phone ─────────────────────
console.log("The key on every diner's phone");
for (const table of [
  "kitchen_tickets", "kitchen_requests", "orders", "table_sessions", "write_off_requests", "discount_requests",
  "coupons", "coupon_redemptions", "staff", "user_logs", "profiles",
  "plan_price_changes", "plan_price_notices", "platform_admins", "platform_admin_audit", "restaurant_admin_notes", "trial_rfcs", "webhook_heartbeats", "restaurant_accounting_records", "terms_acceptances", "rate_limits", "restaurant_tables",
  "icon_groups", "icon_group_items",
  "loyalty_programs", "loyalty_cards", "loyalty_visits", "loyalty_redemptions", "loyalty_adjustments", "ticket_email_outbox", "recovery_nonces", "recovery_runs", "cron_token_claims", "digest_recipients",
  "stock_email_recipients", "stock_email_sends", "stock_email_deliveries", "order_takers", "tip_splits", "tip_split_shifts", "tip_split_shares",
  // Wallet passes: token hashes and iPhones' push tokens, for the routes only.
  "wallet_passes", "wallet_registrations",
  // A customer's RFC and fiscal name, and the factura files: read only through the routes.
  "cfdi_requests", "cfdi_claims", "cfdi_request_private", "cfdi_files", "cfdi_events", "cfdi_purge_queue", "cfdi_upload_reservations",
  // Order ahead: who collects a pickup, its progress and the switch.
  "order_pickups", "order_pickup_private", "restaurant_pickup_settings", "pickup_ready_jobs",
  // The waitlist: names, phones' token hashes and the key its QR carries.
  "restaurant_waitlist_settings", "waitlist_entries",
  // Saldo: prepaid balances, their journal and who approved what. Server only.
  "saldo_settings", "saldo_accounts", "saldo_terms_acceptances", "saldo_load_reservations", "saldo_holds",
  "saldo_entries", "saldo_lots", "saldo_lot_draws", "saldo_lot_returns", "saldo_audit", "saldo_fundings", "saldo_refund_obligations", "saldo_quotes",
  "saldo_refunds", "saldo_refund_attempts", "saldo_refund_payouts", "saldo_clawbacks", "saldo_charge_reads", "saldo_card_requests",
  "pending_signups", "menu_stockouts", "daily_digest_recipients", "daily_digests_due",
  "daily_digest_mailboxes", "daily_digests_due_v2", "daily_digests_due_v3", "daily_digest_batches", "digest_staff_stops",
  "weekly_report_preferences", "weekly_reports", "weekly_report_recipients", "weekly_report_candidates", "weekly_reports_due",
  // A customer's name and what they owe: read only through the routes.
  "customer_accounts", "account_checkouts", "account_movements", "diner_checkouts", "table_session_members", "table_admission_codes",
  // The drawer's shifts and what was taken out of it; the restaurant's costs.
  "cash_shifts", "cash_movements", "cash_withdrawal_retired_refs", "ingredients", "ingredient_prices", "recipe_lines",
  "waste_entries", "ingredient_purchases", "ingredient_counts", "ingredient_consumption", "ingredient_movements",
  // The ledger and everything around it, the bell, the kitchen's paper, a
  // table's division, and what the routes keep for themselves.
  "order_catalog_revisions",
  "offline_sale_queue", "held_cash_receipts", "held_sale_resolutions", "payment_allocations", "order_adjustments", "refund_operations", "refund_allocations", "refund_attempts", "refund_due_attempts", "refund_failures", "refund_fee_epochs", "fee_returns", "fee_reconcile_queue", "refund_due_coverage", "refund_due_reviews", "unmatched_refund_notices",
  "stripe_disputes", "stripe_dispute_movements", "stripe_dispute_events",
  "payments", "refunds_due", "notifications", "print_jobs", "bill_splits", "bill_split_claims", "bill_split_slots", "bill_split_checkout_slots",
  "service_requests", "dish_ratings", "plan_limits", "stock_reservations",
  "terminal_deposits", "platform_fees", "restaurant_billing_operations", "restaurant_subscription_prices",
]) {
  verdict(`cannot read ${table}`, await anon.from(table).select("*").limit(1));
}
// Columns it may read on restaurants — but not the ones about money or founders.
const { data: rcols, error: rerr } = await anon
  .from("restaurants")
  .select("id, name, currency")
  .limit(1);
if (rerr || !rcols?.length) bad("cannot read the public restaurant columns it needs");
else ok("reads only the public restaurant columns");
for (const col of ["founding_number", "subscribed_price", "subscribed_interval", "stripe_account_id", "owner_id"]) {
  const { error } = await anon.from("restaurants").select(col).limit(1);
  if (error) ok(`cannot read restaurants.${col}`);
  else bad(`can read restaurants.${col}`);
}

// Dietary tags ARE public: they show on the dish and filter the menu. What is
// tested here is that they can be read — if the grant ever fell away, the menu
// would lose its allergens with nothing complaining.
{
  const { data, error } = await anon.from("dietary_tags").select("key, label, emoji").limit(1);
  if (!error && data?.length) ok("reads the dietary tags the menu shows");
  else bad(`cannot read dietary_tags (${error?.message ?? "no rows"})`);
}

// ── 2. Privileged functions ────────────────────────────────────────────────
console.log("\nFunctions only the server may call");
for (const [fn, args] of [
  ["open_table_session", { p_restaurant: crypto.randomUUID(), p_table: crypto.randomUUID(), p_max_hours: 8 }],
  ["close_session_if_clear", { p_session: crypto.randomUUID(), p_reason: "paid" }],
  ["claim_founding_price", { p_restaurant: crypto.randomUUID(), p_limit: 50 }],
  ["save_promotion_v1", { p_restaurant: crypto.randomUUID(), p_id: null, p_fields: {}, p_items: [] }],
  ["duplicate_menu_v1", { p_restaurant: crypto.randomUUID(), p_source: crypto.randomUUID() }],
  ["redeem_coupon", { p_coupon_id: crypto.randomUUID() }],
  ["rate_limit_hit", { p_bucket: "probe", p_window_seconds: 60 }],
  // Seeding dietary tags belongs to the trigger and nobody else. RLS would stop
  // it anyway; the grant stops it before it reaches the table.
  ["seed_dietary_tags", { p_restaurant: crypto.randomUUID() }],
  // A card is stamped and redeemed by staff through a route that checks who
  // they are. Called from a phone, either would be a free visit or a free meal.
  ["loyalty_stamp", { p_restaurant: crypto.randomUUID(), p_code: "0000000000AA", p_actor: "anon" }],
  ["loyalty_stamp_v2", { p_restaurant: crypto.randomUUID(), p_code: "0000000000AA", p_actor: "anon", p_order: null }],
  // Answers a card's ticket address: the server's sender only.
  ["ticket_email_address_for_send", { p_restaurant: crypto.randomUUID(), p_card: crypto.randomUUID(), p_claim: crypto.randomUUID(), p_ids: [crypto.randomUUID()] }],
  ["loyalty_redeem", { p_restaurant: crypto.randomUUID(), p_code: "0000000000AA", p_actor: "anon" }],
  // Support's capped money writers (sweep-support 1-4): server only.
  ["support_may_decide_v1", { p_restaurant: crypto.randomUUID(), p_actor_user: crypto.randomUUID(), p_amount: 1, p_currency: "MXN" }],
  ["approve_discount_request_support_v1", { p_request: crypto.randomUUID(), p_restaurant: crypto.randomUUID(), p_actor: "anon", p_amount: 1, p_actor_user: crypto.randomUUID() }],
  ["start_refund_attempt_support_v1", { p_restaurant: crypto.randomUUID(), p_operation: crypto.randomUUID(), p_actor_user: crypto.randomUUID() }],
  ["start_refund_due_attempt_support_v1", { p_restaurant: crypto.randomUUID(), p_due: crypto.randomUUID(), p_refundable_cents: 1, p_refund_ids: [], p_actor_user: crypto.randomUUID() }],
  ["reconcile_refund_due_send_support_v1", { p_restaurant: crypto.randomUUID(), p_due: crypto.randomUUID(), p_attempt: crypto.randomUUID(), p_actor: "anon", p_new: [], p_refundable_cents: 1, p_refund_ids: [], p_actor_user: crypto.randomUUID() }],
  ["prepare_order_refund_manager_v1", { p_restaurant: crypto.randomUUID(), p_order: crypto.randomUUID(), p_actor: "anon", p_legacy_demand: [], p_expected_paid: false, p_expected_account: null, p_expected_hold: null, p_expected_checkout: null, p_actor_user: crypto.randomUUID() }],
  ["loyalty_redeem_once", { p_restaurant: crypto.randomUUID(), p_code: "0000000000AA", p_actor: "anon", p_step: 2, p_round: 0, p_request_key: crypto.randomUUID() }],
  ["loyalty_progress", { p_card: crypto.randomUUID() }],
  // Loyalty QR credential (2026-12-09): the by-card writers, issuance and the
  // manual reissue. Reissue and the inner redeem answer no API role at all.
  ["loyalty_issue_card", { p_restaurant: crypto.randomUUID(), p_goal: 8, p_steps: null, p_owner_hash: null }],
  ["loyalty_reissue_card", { p_card: crypto.randomUUID(), p_restaurant: crypto.randomUUID() }],
  ["loyalty_stamp_by_card", { p_restaurant: crypto.randomUUID(), p_card: crypto.randomUUID(), p_actor: "anon", p_order: null }],
  ["loyalty_redeem_by_card", { p_restaurant: crypto.randomUUID(), p_card: crypto.randomUUID(), p_actor: "anon", p_step: 2 }],
  ["loyalty_redeem_once_by_card", { p_restaurant: crypto.randomUUID(), p_card: crypto.randomUUID(), p_actor: "anon", p_step: 2, p_round: 0, p_request_key: crypto.randomUUID() }],
  ["loyalty_adjust_by_card", { p_restaurant: crypto.randomUUID(), p_card: crypto.randomUUID(), p_actor: "anon", p_delta: 1, p_reason: "probe" }],
  ["set_card_email_by_card", { p_restaurant: crypto.randomUUID(), p_card: crypto.randomUUID(), p_email: null, p_actor: "anon", p_notice: "v", p_owner_hash: null, p_token_hash: null }],
  ["attach_loyalty_card_by_card", { p_restaurant: crypto.randomUUID(), p_card: crypto.randomUUID(), p_order: crypto.randomUUID(), p_session: null, p_actor: "anon", p_staff: true, p_current_card: null }],
  ["loyalty_delete_card_by_card", { p_restaurant: crypto.randomUUID(), p_card: crypto.randomUUID(), p_actor: "anon" }],
  ["loyalty_owner_write_by_card", { p_card: crypto.randomUUID(), p_owner_hash: "x", p_remove: false }],
]) {
  const { error } = await anon.rpc(fn, args);
  if (error) ok(`anon cannot call ${fn}()`);
  else bad(`anon called ${fn}()`);
}

// ── 3. One restaurant reaching another ─────────────────────────────────────
console.log("\nA signed-in restaurant reaching another's data");
// The pair is CHOSEN, not whatever the database hands back first.
//
// It used to take `restaurants[0]` from an unordered `limit(3)` and sign in
// with one hardcoded password. The row that came back first was a seeded
// restaurant with a null `owner_id`, so there was no owner to be, and the
// whole section below — eight cross-tenant reads and a write — printed
// SKIPPED and ran none of it. Every run, on every machine, for as long as
// that row happened to sort first.
// Ordered, Demo Bistro first — the same restaurant the every-table sweep
// calls home. Unordered, Postgres returns rows in whatever order an update
// last left them: an api case that touched another restaurant made it "mine"
// and Demo "theirs", the fixture was planted into the sweep's own home, and
// half the sweep had nothing to attack.
const { data: unordered } = await admin.from("restaurants").select("id, name, owner_id").order("name");
const restaurants = [...(unordered ?? [])].sort((a, b) => Number(b.name === "Demo Bistro") - Number(a.name === "Demo Bistro"));
const users = await everyLogin(admin);

const asUser = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL,
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
);

// Whoever can actually be signed in as. Both passwords, because the demo
// restaurant and the test ones do not share one.
let mine = null;
let signIn = { error: new Error("no restaurant has an owner who can sign in") };
for (const r of restaurants ?? []) {
  const owner = users.find(u => u.id === r.owner_id);
  if (!owner?.email) continue;
  for (const password of [demo, test]) {
    const attempt = await asUser.auth.signInWithPassword({ email: owner.email, password });
    if (!attempt.error) { mine = r; signIn = attempt; break; }
  }
  if (mine) break;
}
const theirs = restaurants?.find(r => r.id !== mine?.id);

// The victim needs something worth stealing.
//
// Every read below was passing because the restaurant next door happened to
// be empty — eight tables, eight green ticks, nothing asked. Planted here,
// attacked by this section AND by the every-table sweep further down, and
// removed at the end whatever happens in between.
const fixture = theirs ? await plantNeighbour(admin, theirs.id) : null;
if (theirs && !fixture?.planted.order) {
  bad("could not plant anything in the restaurant next door — the reads below prove nothing");
}

if (signIn.error || !mine || !theirs) {
  // Loud, never skipped: a security section that does not run has to look
  // like a failure, or it reads as a pass forever.
  bad(`the cross-tenant checks did not run — ${signIn.error?.message ?? "no second restaurant"}`);
} else {
  for (const table of ["orders", "table_sessions", "write_off_requests", "discount_requests", "coupons", "user_logs", "staff", "icon_groups"]) {
    verdict(
      `${mine.name} cannot read ${theirs.name}'s ${table}`,
      await asUser.from(table).select("id").eq("restaurant_id", theirs.id).limit(1),
    );
  }
  for (const [table, key] of [["stock_email_recipients", "id"], ["stock_email_sends", "send_day"], ["stock_email_deliveries", "email_key"], ["order_takers", "order_id"], ["tip_splits", "id"], ["tip_split_shifts", "split_id"], ["tip_split_shares", "split_id"],
    ["cfdi_requests", "id"], ["cfdi_claims", "order_id"], ["cfdi_request_private", "rfc"], ["cfdi_files", "id"], ["cfdi_events", "id"], ["cfdi_purge_queue", "object_key"], ["cfdi_upload_reservations", "object_key"],
    ["order_pickups", "order_id"], ["order_pickup_private", "customer_name"], ["restaurant_pickup_settings", "enabled"], ["pickup_ready_jobs", "order_id"],
    ["wallet_passes", "apple_token_hash"], ["wallet_registrations", "push_token"]]) {
    verdict(`${mine.name} cannot read ${table} with a signed-in session`, await asUser.from(table).select(key).limit(1));
  }
  // And must not be able to write into their tables either.
  const { error: wErr } = await asUser
    .from("restaurant_tables")
    .insert({ restaurant_id: theirs.id, label: "intruso" })
    .select();
  if (wErr) ok(`${mine.name} cannot add a table to ${theirs.name}`);
  else bad(`${mine.name} added a table to ${theirs.name}`);
}

// ── 4. The API routes, with no session at all ──────────────────────────────
console.log("\nAPI routes without a session");
for (const [method, path, body] of [
  ["GET", "/api/table-bill?tableId=" + crypto.randomUUID(), null],
  ["GET", "/api/badges", null],
  ["POST", "/api/bill/write-off", { tableId: crypto.randomUUID(), reason: "walkout" }],
  ["POST", "/api/bill/write-off/approve", { requestId: crypto.randomUUID(), approve: true }],
  ["POST", "/api/table-payment", { tableId: crypto.randomUUID(), settlement: "cash" }],
  ["POST", "/api/settings", { name: "hacked" }],
  ["POST", "/api/saldo/refund/read", {}],
  ["POST", "/api/saldo/card/find", { proof: "folio", value: "1" }],
  ["POST", "/api/saldo/card/decide", { requestId: crypto.randomUUID(), approve: true }],
  ["POST", "/api/menu/duplicate", {}],
  ["POST", "/api/coupons", { code: "AAA-BBB", kind: "percent", value: 10 }],
  ["POST", "/api/staff", { email: "x@y.z", role: "owner" }],
  ["PATCH", "/api/orders", { id: crypto.randomUUID(), status: "ready" }],
  ["POST", "/api/dietary-tags", { label: "colado" }],
  ["PATCH", "/api/dietary-tags", { id: crypto.randomUUID(), label: "colado" }],
  ["DELETE", "/api/dietary-tags", { id: crypto.randomUUID() }],
  ["POST", "/api/icon-groups", { name: "colado", variant: "addon", icons: [{ emoji: "🌮" }] }],
  ["PATCH", "/api/icon-groups", { id: crypto.randomUUID(), name: "colado" }],
  ["DELETE", "/api/icon-groups", { id: crypto.randomUUID() }],
]) {
  const res = await fetch(BASE + path, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 401 || res.status === 403) ok(`${method} ${path.split("?")[0]} → ${res.status}`);
  else bad(`${method} ${path.split("?")[0]} → ${res.status} (expected 401/403)`);
}

// ── 5. Signed in, but pointing at the restaurant next door ────────────────
// The realistic case: not a stranger, but one of our own customers with a
// valid session sending another restaurant's id.
if (!signIn.error && theirs) {
  console.log("\nSigned in, aiming at another restaurant");
  const cookie = sessionCookieHeader(signIn.data.session, process.env.NEXT_PUBLIC_SUPABASE_URL);
  // A read that failed, or a neighbour with no table, used to skip every check
  // that aims at its table, the collection's included, and print nothing
  // (audit M, finding 3). Both are failures now.
  const { data: theirTables, error: tablesError } = await admin
    .from("restaurant_tables").select("id").eq("restaurant_id", theirs.id).limit(1);
  const theirTable = theirTables?.[0]?.id;
  if (tablesError || !theirTable) bad(`no table next door to aim at: ${tablesError?.message ?? "none found"}`);
  const { data: theirOrders, error: ordersError } = await admin
    .from("orders").select("id").eq("restaurant_id", theirs.id).eq("paid", false).limit(1);
  if (ordersError) bad(`could not read the orders next door: ${ordersError.message}`);

  const call = async (method, path, body) => {
    const res = await fetch(BASE + path, {
      method, headers: { "Content-Type": "application/json", cookie },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, text: await res.text() };
  };

  if (theirTable) {
    const r1 = await call("GET", `/api/table-bill?tableId=${theirTable}`);
    // The endpoint scopes by the actor's restaurant, so it must come back empty.
    if (r1.status !== 200 || /"orders":\s*\[\]/.test(r1.text)) ok("table-bill of another restaurant's table is empty");
    else bad(`table-bill returned another restaurant's bill: ${r1.text.slice(0, 90)}`);
  }

  // The collection builds its own tables, so it runs whatever the lookup above found.
  // A table each side owes exactly MX$200 on, with nothing collected, so
  // the request below is one the rightful restaurant can collect. A real
  // table's balance could already be part-paid, and a stale-balance refusal
  // then passed here without the restaurant scope ever being tested
  // (cross-review of batch 5). The positive control proves the request.
  // Every row is registered the moment it exists, so a failure halfway
  // through setup still leaves nothing behind (cross-review of batch 5).
  const made = [];
  const collectable = async (restaurantId, label) => {
    const f = { restaurantId, table: null, session: null };
    made.push(f);
    const { data: t, error: te } = await admin.from("restaurant_tables")
      .insert({ restaurant_id: restaurantId, label }).select("id, label").single();
    if (te || !t) throw new Error(`fixture table: ${te?.message}`);
    f.table = t.id;
    const { data: sat, error: se } = await admin.from("table_sessions")
      .insert({ restaurant_id: restaurantId, table_id: t.id }).select("id").single();
    if (se || !sat) throw new Error(`fixture sitting: ${se?.message}`);
    f.session = sat.id;
    const { error: oe } = await admin.from("orders").insert({
      restaurant_id: restaurantId, table_id: t.id, table_label: t.label, session_id: sat.id,
      items: [], subtotal: 200, total: 200, currency: "MXN", status: "ready", paid: false, note: "rls-collect",
    });
    if (oe) throw new Error(`fixture order: ${oe.message}`);
    return f;
  };
  const paidOn = async session => {
    const { data, error } = await admin.from("payments").select("amount").eq("session_id", session);
    if (error) throw new Error(`payments read: ${error.message}`);
    return data;
  };
  // With the table's own order ids, as the dialog sends them (sweep-bills 1):
  // the attempt on another restaurant's table is then refused for the table,
  // not for a missing list.
  const collect = async table => {
    const { data, error } = await admin.from("orders").select("id").eq("table_id", table).eq("paid", false);
    if (error) throw new Error(`fixture orders: ${error.message}`);
    return call("POST", "/api/table-payment",
      { tableId: table, settlement: "cash", expected: 200, currency: "MXN", ref: crypto.randomUUID(), orderIds: data.map(o => o.id) });
  };
  const since = new Date().toISOString();
  try {
    const ours = await collectable(mine.id, `rls-collect-own-${Date.now()}`);
    const next = await collectable(theirs.id, `rls-collect-next-${Date.now()}`);
    const control = await collect(ours.table);
    const ownPaid = await paidOn(ours.session);
    const own = ownPaid.reduce((sum, p) => sum + Number(p.amount), 0);
    if (control.status === 200 && ownPaid.length === 1 && own === 200) ok("the same request collects our own MX$200 table (the control)");
    else bad(`the control did not collect our own table (${control.status}, ${ownPaid.length} payment(s), MX$${own})`);
    const r2 = await collect(next.table);
    const nextPaid = await paidOn(next.session);
    if (r2.status >= 400 && nextPaid.length === 0) ok(`cannot settle another restaurant's table (${r2.status})`);
    else bad(`settled another restaurant's table (${r2.status}, ${nextPaid.length} payment(s))`);
  } catch (error) {
    bad(`the collection fixture could not run: ${error.message}`);
  } finally {
    // Each delete is checked, and what it made is counted again afterwards:
    // a payment that failed to delete is MX$200 left in the dev ledger.
    const failed = [];
    const drop = async (what, query) => { const { error } = await query; if (error) failed.push(`${what}: ${error.message}`); };
    for (const f of made) {
      if (f.session) {
        await drop("payments", admin.from("payments").delete().is("account_id", null).eq("session_id", f.session));
        await drop("orders", admin.from("orders").delete().eq("session_id", f.session));
        await drop("sitting", admin.from("table_sessions").delete().eq("id", f.session));
      }
      if (f.table) await drop("table", admin.from("restaurant_tables").delete().eq("id", f.table));
    }
    // Only the control's own log line: MX$200 in cash, by this login, since the fixture started.
    await drop("log", admin.from("user_logs").delete().eq("restaurant_id", mine.id).eq("entity", "bill").eq("action", "paid")
      .eq("actor_email", signIn.data.user.email).gte("created_at", since).like("detail", "%amount=200.00%").like("detail", "%method=cash%"));
    const tables = made.map(f => f.table).filter(Boolean);
    const sessions = made.map(f => f.session).filter(Boolean);
    const left = [
      tables.length ? (await admin.from("restaurant_tables").select("id", { count: "exact", head: true }).in("id", tables)).count : 0,
      sessions.length ? (await admin.from("payments").select("id", { count: "exact", head: true }).in("session_id", sessions)).count : 0,
    ];
    if (failed.length || left.some(n => n !== 0)) bad(`the collection fixture was not fully removed: ${failed.join("; ") || `${left[0]} table(s), ${left[1]} payment(s) left`}`);
  }

  if (theirTable) {
    const r3 = await call("POST", "/api/bill/write-off", { tableId: theirTable, reason: "walkout" });
    if (r3.status >= 400) ok(`cannot cancel another restaurant's bill (${r3.status})`);
    else bad(`cancelled another restaurant's bill (${r3.status})`);
  }
  if (theirOrders?.[0]) {
    const r4 = await call("PATCH", "/api/orders", { id: theirOrders[0].id, status: "ready" });
    if (r4.status >= 400) ok(`cannot move another restaurant's order (${r4.status})`);
    else bad(`moved another restaurant's order (${r4.status})`);
  }
  // And checkout: an order in MY restaurant with SOMEBODY ELSE'S table.
  if (theirTable && mine) {
    const r5 = await fetch(BASE + "/api/checkout", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ restaurantId: mine.id, tableId: theirTable, items: [] }),
    });
    if (r5.status >= 400) ok(`checkout refuses another restaurant's table (${r5.status})`);
    else bad(`checkout accepted another restaurant's table (${r5.status})`);
  }

  // Paying at the till is the restaurant's call, not the customer's phone. If
  // `payLater` could be claimed with the switch off, anyone could take food
  // without paying via the general QR — and nobody to bill for it.
  const { data: off } = await admin
    .from("restaurants").select("id, name")
    .eq("allow_pay_later", false).limit(1).maybeSingle();
  // With a real dish: an empty cart is refused for being empty, and that test
  // would pass even if the permission did not exist.
  const { data: dish } = await admin
    .from("menu_items").select("id, name, price")
    .eq("restaurant_id", off?.id ?? "").eq("available", true).limit(1).maybeSingle();
  if (off && dish) {
    const r6 = await fetch(BASE + "/api/checkout", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        restaurantId: off.id, tableId: null, payLater: true,
        items: [{ itemId: dish.id, name: dish.name, price: dish.price, qty: 1, emoji: "🍽️", mods: {} }],
      }),
    });
    if (r6.status >= 400) ok(`checkout refuses pay-at-counter where it is off (${r6.status})`);
    else bad(`checkout allowed pay-at-counter where it is off (${r6.status})`);
  }
}


// ── Icon groups, belonging to the restaurant that made them ─────────────────
// The service key writes them, and it bypasses RLS: the only thing separating
// one owner's group from another is the route's `.eq("restaurant_id")`. And
// PostgREST does not complain when a filter matches nothing, so reading the
// status is not enough — look at the row again and see it is as it was.
if (!signIn.error && theirs) {
  console.log("\nIcon groups belonging to the restaurant next door");
  const cookie = sessionCookieHeader(signIn.data.session, process.env.NEXT_PUBLIC_SUPABASE_URL);

  const { data: victim } = await admin
    .from("icon_groups")
    .insert({ restaurant_id: theirs.id, variant: "addon", name: "probe-rls", sort_order: 99 })
    .select("id, name")
    .single();
  await admin.from("icon_group_items").insert({ group_id: victim.id, emoji: "🌮", sort_order: 0 });

  const call = async (method, body) => {
    const res = await fetch(BASE + "/api/icon-groups", {
      method, headers: { "Content-Type": "application/json", cookie },
      body: JSON.stringify(body),
    });
    return res.status;
  };

  const renamed = await call("PATCH", { id: victim.id, name: "secuestrado" });
  const { data: afterPatch } = await admin
    .from("icon_groups").select("name").eq("id", victim.id).maybeSingle();
  if (afterPatch?.name === "probe-rls") ok(`cannot rename another restaurant's icon group (${renamed})`);
  else bad(`renamed another restaurant's icon group (${renamed})`);

  const removed = await call("DELETE", { id: victim.id });
  const { data: afterDelete } = await admin
    .from("icon_groups").select("id").eq("id", victim.id).maybeSingle();
  if (afterDelete) ok(`cannot delete another restaurant's icon group (${removed})`);
  else bad(`deleted another restaurant's icon group (${removed})`);

  // The kitchen does not touch the menu: the route asks for management, not just a session.
  const kitchen = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
  );
  const kSignIn = await kitchen.auth.signInWithPassword({
    email: "demo-kitchen@tabletap.shop", password: demo,
  });
  if (!kSignIn.error) {
    const kCookie = sessionCookieHeader(kSignIn.data.session, process.env.NEXT_PUBLIC_SUPABASE_URL);
    const res = await fetch(BASE + "/api/icon-groups", {
      method: "POST",
      headers: { "Content-Type": "application/json", cookie: kCookie },
      body: JSON.stringify({ name: "cocina", variant: "addon", icons: [{ emoji: "🌮" }] }),
    });
    if (res.status === 403) ok("kitchen cannot create icon groups (403)");
    else {
      bad(`kitchen created an icon group (${res.status})`);
      // If it really got in, delete by id — never by name: a `delete` by name in
      // production would take out somebody else's group.
      const { id } = await res.json().catch(() => ({}));
      if (id) await admin.from("icon_groups").delete().eq("id", id);
    }
  }

  // And their neighbour cannot read them with their own session either.
  verdict(
    `${mine.name} cannot read ${theirs.name}'s icon group items`,
    await asUser.from("icon_group_items").select("emoji").eq("group_id", victim.id).limit(1),
  );

  // ── The neighbour's dietary tags ────────────────────────────────────────
  // Public to read, nobody else's to write. And a deletion strips the tag off
  // the dishes, so another restaurant's id slipping past the filter would
  // detach tags from a menu that is not theirs.
  const { data: theirTag } = await admin
    .from("dietary_tags").select("id, key, label")
    .eq("restaurant_id", theirs.id).limit(1).maybeSingle();

  if (theirTag) {
    const renameTag = await fetch(BASE + "/api/dietary-tags", {
      method: "PATCH", headers: { "Content-Type": "application/json", cookie },
      body: JSON.stringify({ id: theirTag.id, label: "secuestrada" }),
    });
    const { data: tagAfter } = await admin
      .from("dietary_tags").select("label").eq("id", theirTag.id).maybeSingle();
    if (tagAfter?.label === theirTag.label) ok(`cannot rename another restaurant's dietary tag (${renameTag.status})`);
    else bad(`renamed another restaurant's dietary tag (${renameTag.status})`);

    const dropTag = await fetch(BASE + "/api/dietary-tags", {
      method: "DELETE", headers: { "Content-Type": "application/json", cookie },
      body: JSON.stringify({ id: theirTag.id }),
    });
    const { data: tagStill } = await admin
      .from("dietary_tags").select("id").eq("id", theirTag.id).maybeSingle();
    if (tagStill) ok(`cannot delete another restaurant's dietary tag (${dropTag.status})`);
    else bad(`deleted another restaurant's dietary tag (${dropTag.status})`);
  }

  // Collect the probe: nothing this check creates is left behind.
  await admin.from("icon_groups").delete().eq("id", victim.id);
}

// ── A member's own rows, pointed somewhere else ─────────────────────────────
// Everything above reaches for a NEIGHBOUR's row. This is the other shape: a
// row of your own, rewritten to point at the neighbour. The service-request
// policy checked the request's restaurant and not its table's, and the whole
// row was writable, so a kitchen login could aim its own open call at another
// restaurant's table; that table's real calls were then answered "already
// asked" and reached nobody. And the orders page handed every role the
// printer's credential, which kept working after the person was removed.
{
  console.log("\n  A member's own rows\n");
  const { data: rs3 } = await admin.from("restaurants").select("id, name, print_token");
  const home = rs3.find(r => r.name === "Demo Bistro") ?? rs3[0];
  const away = rs3.find(r => r.id !== home.id);
  const kitchen = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY);
  const kSignIn = await kitchen.auth.signInWithPassword({ email: "demo-kitchen@tabletap.shop", password: demo });
  const signInError = kSignIn.error?.message;
  const [{ data: myTable }, { data: theirTable }] = await Promise.all([
    admin.from("restaurant_tables").select("id, label").eq("restaurant_id", home.id).limit(1).maybeSingle(),
    away ? admin.from("restaurant_tables").select("id").eq("restaurant_id", away.id).limit(1).maybeSingle() : { data: null },
  ]);
  if (signInError || !myTable || !theirTable) {
    bad(`the own-row checks did not run — ${signInError ?? "no table in each restaurant"}`);
  } else {
    const { data: probe } = await admin.from("service_requests")
      .insert({ restaurant_id: home.id, table_id: myTable.id, table_label: myTable.label, kind: "waiter" })
      .select("id").single();
    try {
      await kitchen.from("service_requests").update({ table_id: theirTable.id, kind: "bill" }).eq("id", probe.id);
      const { data: moved } = await admin.from("service_requests").select("table_id, kind").eq("id", probe.id).single();
      if (moved.table_id === myTable.id && moved.kind === "waiter") ok("kitchen cannot point its request at another restaurant's table");
      else bad(`kitchen rewrote its request to ${JSON.stringify(moved)}`);
      await kitchen.from("service_requests").update({ status: "paid" }).eq("id", probe.id);
      const { data: odd } = await admin.from("service_requests").select("status").eq("id", probe.id).single();
      if (odd.status === "open") ok("kitchen cannot give a request a status the app does not have");
      else bad(`kitchen set a request's status to ${odd.status}`);
      // The kitchen answers calls through its own route now and writes nothing
      // here; the control is the floor's one write, so the refusals above are
      // the policy speaking and not a dead session.
      await kitchen.from("service_requests").update({ status: "done" }).eq("id", probe.id);
      const { data: still } = await admin.from("service_requests").select("status").eq("id", probe.id).single();
      if (still.status === "open") ok("kitchen cannot write a service request directly");
      else bad(`kitchen wrote a service request directly (${still.status})`);
      const waiter = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY);
      const { error: waiterError } = await waiter.auth.signInWithPassword({ email: "demo-waiter@tabletap.shop", password: demo });
      if (waiterError) bad(`cannot sign in as the waiter — the control did not run: ${waiterError.message}`);
      else {
        await waiter.from("service_requests").update({ status: "done" }).eq("id", probe.id);
        const { data: done } = await admin.from("service_requests").select("status").eq("id", probe.id).single();
        if (done.status === "done") ok("the floor can still mark a request answered");
        else bad(`the waiter could not mark the request answered (${done.status})`);
      }
    } finally {
      await admin.from("service_requests").delete().eq("id", probe.id);
    }

    if (!home.print_token) bad(`${home.name} has no printer token — the credential check did not run`);
    else {
      const kCookie = sessionCookieHeader(kSignIn.data.session, process.env.NEXT_PUBLIC_SUPABASE_URL);
      const res = await fetch(BASE + "/dashboard/orders", { headers: { cookie: kCookie } });
      const page = await res.text();
      if (!page.includes("tt-dash")) bad(`the kitchen's orders page did not render (${res.status}) — the credential check did not run`);
      else if (page.includes(home.print_token)) bad("the orders page hands the kitchen the printer's credential");
      else ok("the orders page does not carry the printer's credential");
    }
  }
}

// ── One tenant does not read the one next door ──────────────────────────────
// The row policy on `restaurants` shows every row — the menu hangs off a QR —
// so the only thing separating one restaurant from another is the column list.
// With SELECT on the whole table, the kitchen account could read the plan, the
// billing status and everyone's Stripe accounts.
{
  const staff = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
  );
  // Checked, because every assertion below passes just as well signed out: an
  // anonymous key cannot read these columns either, so a failed sign-in
  // printed four oks about a staff account that never took part.
  const { error: staffErr } = await staff.auth.signInWithPassword({
    email: "demo-kitchen@tabletap.shop", password: demo,
  });
  if (staffErr) {
    bad(`cannot sign in as the kitchen — the staff column checks went unchecked (${staffErr.message})`);
  } else {
    for (const col of ["owner_id", "stripe_account_id", "stripe_customer_id", "plan_status"]) {
      const { data, error } = await staff.from("restaurants").select(col).limit(1);
      if (error || !data?.length) ok(`staff cannot read restaurants.${col}`);
      else bad(`staff read restaurants.${col} across every tenant`);
    }
  }

  // And what is genuinely public stays public, timezone included: without it the
  // menu fell back to America/Mexico_City silently and opened at the wrong hour.
  const guest = anon;
  const { data: tz, error: tzErr } = await guest
    .from("restaurants").select("id, name, timezone").limit(1).maybeSingle();
  if (!tzErr && tz?.timezone) ok("anon reads the public menu columns, timezone included");
  else bad(`anon cannot read the menu's own columns (${tzErr?.message ?? "no timezone"})`);
}

// ── The kitchen cooks; it does not count the drawer ────────────────────────
//
// `payments` was readable by the whole team, the pass included. That was
// invisible while every payment was anonymous — once the ledger carried real
// amounts and the name of whoever took the cash, it meant a kitchen hand could
// read the restaurant's takings and see what each person on the floor had
// collected.
{
  const kitchen = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
  );
  const { error: inErr } = await kitchen.auth.signInWithPassword({
    email: "demo-kitchen@tabletap.shop",
    password: demo,
  });
  if (inErr) {
    bad("cannot sign in as the kitchen — the takings check did not run");
  } else {
    const { data: restaurants } = await admin.from("restaurants").select("id,name");
    const home = restaurants?.find(r => r.name === "Demo Bistro");
    if (!home) bad("no Demo Bistro for the kitchen privacy check");
    else await checkKitchenMoney({ admin, kitchen, home, ok, bad, base: BASE });
    const seen = await kitchen.from("payments").select("id").limit(1);
    (seen.error || (seen.data ?? []).length === 0)
      ? ok("the kitchen cannot read the takings")
      : bad("the kitchen reads payments — it can see what the floor collected");

    // Nor the floor: every money screen reads on the server behind its own
    // role check, and a direct select handed a cashier every collector's
    // receipts (Codex sweep 2).
    const floor = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL,
      process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    );
    const { error: floorErr } = await floor.auth.signInWithPassword({
      email: "demo-cashier@tabletap.shop",
      password: demo,
    });
    const paid = await floor.from("payments").select("id").limit(1);
    if (floorErr) bad(`cannot sign in as the cashier — whether they read payments went unchecked (${floorErr.message})`);
    else (paid.error || (paid.data ?? []).length === 0)
      ? ok("a cashier cannot read the payment ledger directly")
      : bad("a cashier reads payments — every collector's receipts, restaurant-wide");
  }
}

// ── Every table, every role, measured by effect ────────────────────────────
//
// The checks above name the leaks somebody thought of. This one names none: it
// walks every tenant-scoped table as every role and asks whether another
// restaurant's rows can be read or destroyed. It exists because each hand
// review found a different thing, which is a sign the reviewing should not be
// by hand.
//
// It measures EFFECT, never the absence of an error. A write RLS filters to
// zero rows returns no error at all, and reading that as "allowed" reported
// four tables as wide open that were all fine.
{
  console.log("\n  Every table, every role\n");

  const { data: rs } = await admin.from("restaurants").select("id,name");
  const home = rs.find(r => r.name === "Demo Bistro") ?? rs[0];
  const others = rs.filter(r => r.id !== home.id).map(r => r.id);

  // Deliberately public: a diner scanning a QR has no login and must be able to
  // read the menu. Every other tenant-scoped table must be invisible.
  const PUBLIC_MENU = ["categories", "dietary_tags", "menu_items", "menus", "promotions"];
  const TENANT = ["bill_splits", "categories", "coupon_redemptions", "coupons", "dietary_tags",
    "discount_requests", "dish_ratings", "icon_groups", "menu_items", "menus", "notifications",
    "kitchen_tickets", "kitchen_requests", "orders", "payments", "print_jobs", "promotions", "restaurant_tables", "service_requests",
    "staff", "table_sessions", "user_logs", "write_off_requests",
    "loyalty_programs", "loyalty_cards", "loyalty_visits", "loyalty_redemptions", "loyalty_adjustments",
    "customer_accounts", "account_checkouts", "diner_checkouts", "table_session_members",
    "stripe_disputes", "stripe_dispute_movements", "stripe_dispute_events",
    "cash_shifts", "cash_movements", "ingredients", "ingredient_prices", "recipe_lines",
    "waste_entries", "ingredient_purchases", "ingredient_counts", "ingredient_consumption", "ingredient_movements", "terminal_deposits", "platform_fees"];
  const TEAM = [["anon", null], ["owner", "demo@tabletap.shop"], ["manager", "demo-manager@tabletap.shop"],
    ["waiter", "demo-waiter@tabletap.shop"], ["cashier", "demo-cashier@tabletap.shop"],
    ["kitchen", "demo-kitchen@tabletap.shop"]];

  if (others.length === 0) {
    bad("only one restaurant exists — cross-tenant checks cannot run");
  }

  // A neighbour with one of everything.
  //
  // Without a foreign row to reach for, the sweep passed on twelve of
  // twenty-one tables by finding nothing to attack — a green tick for a
  // question never asked, which is exactly how a leak survives a check that
  // "passed". Planted here, attacked below, removed after.
  // Already planted, above, into the restaurant this sweep also attacks.
  if (!fixture?.planted.payment) {
    bad("no neighbour's payment was planted — orders/payments went unchecked");
  }

  // Which tables this sweep could actually bite on, so a silent gap is visible.
  const testable = [];
  for (const table of TENANT) {
    const { count } = await admin
      .from(table).select("id", { count: "exact", head: true }).in("restaurant_id", others);
    if ((count ?? 0) > 0) testable.push(table);
  }
  const untested = TENANT.filter(t => !testable.includes(t));
  console.log(`  ..       attacking ${testable.length}/${TENANT.length} tables that hold another restaurant's rows`);
  if (untested.length) console.log(`  ..       no fixture, so not attacked: ${untested.join(", ")}`);
  for (const must of ["orders", "payments", "menu_items", "staff"]) {
    if (testable.includes(must)) continue;
    // The fixture is planted, so a gap here is a real fault.
    bad(`${must} has no other restaurant's rows — this sweep proves nothing about it`);
  }

  for (const [role, email] of TEAM) {
    const who = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL,
      process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    );
    if (email) {
      const { error } = await who.auth.signInWithPassword({ email, password: demo });
      if (error) { bad(`cannot sign in as ${role} — this role went unchecked`); continue; }
    }
    let reads = 0, writes = 0;
    for (const table of TENANT) {
      const seen = await who.from(table).select("id").in("restaurant_id", others).limit(1);
      if (!seen.error && seen.data?.length && !PUBLIC_MENU.includes(table)) {
        reads++; bad(`${role} reads ${table} belonging to another restaurant`);
      }
      // Try to destroy a real foreign row, then ask the secret key whether it survived.
      const { data: victim } = await admin
        .from(table).select("id").in("restaurant_id", others).limit(1).maybeSingle();
      if (!victim) continue;
      await who.from(table).delete().eq("id", victim.id);
      const { data: alive } = await admin.from(table).select("id").eq("id", victim.id).maybeSingle();
      if (!alive) { writes++; bad(`${role} DESTROYED a row of ${table} in another restaurant`); }
    }
    if (reads === 0 && writes === 0) {
      ok(`${role} reaches nothing of another restaurant's, by read or by write`);
    }
  }

}

// ── The other door: realtime ────────────────────────────────────────────────
//
// Everything above asks PostgREST. The kitchen board does not — it subscribes,
// and `orders` and `service_requests` are in the realtime publication. A row
// arriving down a socket has bypassed every check in this file if RLS does not
// reach that far, and nothing here had ever asked whether it does.
//
// Judged the only way a negative is worth anything: the channel is first shown
// to be live by receiving an event it IS entitled to, and only then asked for
// one it is not. Without that, "no payload arrived" and "realtime is off" look
// exactly alike — which is how this check would come to pass while proving
// nothing.
// Its own block: it names its own restaurants, apart from the ones above.
{
  console.log("\n  Realtime\n");

  const { data: rs2 } = await admin.from("restaurants").select("id, name");
  const mine = rs2.find(r => r.name === "Demo Bistro") ?? rs2[0];
  const theirs = rs2.find(r => r.id !== mine.id);
  const PROBE = "rls realtime probe";

  const listen = async (client, restaurantId, table = "orders") => {
    const seen = [];
    const channel = client
      .channel(`rls-${table}-${restaurantId}-${Date.now()}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table, filter: `restaurant_id=eq.${restaurantId}` },
        payload => seen.push(payload.new?.id ?? payload.old?.id),
      );
    const status = await new Promise(resolve => {
      channel.subscribe(st => {
        if (["SUBSCRIBED", "CHANNEL_ERROR", "TIMED_OUT", "CLOSED"].includes(st)) resolve(st);
      });
      setTimeout(() => resolve("NO_STATUS"), 20000);
    });
    return { seen, status };
  };

  /**
   * Wait for what should arrive, not for a fixed number of seconds.
   *
   * A sleep long enough to be reliable is a sleep that makes the whole gate
   * slow, and one short enough to be quick fails on a slow afternoon — this
   * check reported a leak-free app as broken exactly once that way, which is
   * how a gate teaches people to ignore it. So: return the moment the event
   * lands, and only give up at the deadline.
   */
  const settle = async (seen, want, ms) => {
    const until = Date.now() + ms;
    while (Date.now() < until && seen.length < want) await new Promise(r => setTimeout(r, 250));
    // A breath after the last one, so a SECOND payload that should not exist
    // still has time to show up and be counted.
    await new Promise(r => setTimeout(r, 750));
    return seen.length;
  };

  const plant = async restaurantId => {
    const { data } = await admin.from("orders").insert({
      restaurant_id: restaurantId, status: "received", paid: true, subtotal: 1,
      service_fee: 0, tip: 0, tax_pct: 0, total: 1, currency: "MXN", note: PROBE,
      items: [{ itemId: "x", name: PROBE, emoji: "x", price: 1, qty: 1, mods: {} }],
    }).select("id").maybeSingle();
    return data?.id ?? null;
  };

  const kitchen = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
  );
  const { data: kitchenAuth, error: signInError } = await kitchen.auth.signInWithPassword({
    email: "demo-kitchen@tabletap.shop",
    password: demo,
  });
  // The socket is a separate connection with its own idea of who is asking,
  // and orders belong to the team under RLS. The client usually carries the
  // session across on its own — removing this line does not reproduce the
  // failure — but "usually" is what this check kept tripping over, and the app
  // states it outright in useLiveOrders. Stated here too, with the retry below
  // for the race that is actually left.
  if (kitchenAuth?.session) kitchen.realtime.setAuth(kitchenAuth.session.access_token);

  if (signInError) {
    bad(`cannot sign in as the kitchen — realtime went unchecked: ${signInError.message}`);
  } else if (!theirs) {
    bad("only one restaurant exists — the realtime check cannot run");
  } else {
    // 1. Live? Its own restaurant's ticket must arrive, or nothing below means
    //    anything.
    // The kitchen's board follows its money-free tickets; the floor follows orders.
    const own = await listen(kitchen, mine.id, "kitchen_tickets");
    const ownOrders = await listen(kitchen, mine.id);
    // Planted twice if the first one does not arrive. SUBSCRIBED is the client
    // saying it asked, not the server saying it is wired up, and the gap
    // between the two is real — a first ticket can fall into it. A second one
    // a breath later cannot fall into the same gap, so one delivery out of two
    // proves the socket is live while a dead subscription still fails both.
    const ownId = await plant(mine.id);
    await settle(own.seen, 1, 20000);
    if (own.seen.length === 0) {
      // Cleaned by note with the rest of them, below.
      await plant(mine.id);
      await settle(own.seen, 1, 20000);
    }
    await kitchen.removeAllChannels();
    ownOrders.seen.length === 0
      ? ok("the kitchen hears its tickets, never its restaurant's orders")
      : bad(`realtime handed the kitchen ${ownOrders.seen.length} of its own restaurant's orders, money and all`);

    if (own.seen.length === 0) {
      bad(`realtime delivered nothing for the kitchen's own restaurant after two tickets (${own.status}) — the check below would prove nothing`);
    } else {
      ok("realtime reaches the board it belongs to");

      // 2. And now somebody else's, asked for by id — as staff elsewhere, and
      //    as nobody at all.
      // Nobody at all: no token on this one, deliberately.
      const anon = createClient(
        process.env.NEXT_PUBLIC_SUPABASE_URL,
        process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
      );
      const [asStaff, asAnon, asAnonTickets] = await Promise.all([
        listen(kitchen, theirs.id, "kitchen_tickets"), listen(anon, theirs.id), listen(anon, theirs.id, "kitchen_tickets"),
      ]);
      const theirId = await plant(theirs.id);
      // Nothing SHOULD arrive here, so there is nothing to wait for: this is
      // the one place a fixed wait is right, and it is as long as the wait
      // above took to deliver, so a slow socket cannot pass for a safe one.
      await settle(asStaff.seen, 1, 12000);
      await Promise.all([kitchen.removeAllChannels(), anon.removeAllChannels()]);

      asStaff.seen.length === 0
        ? ok("a kitchen elsewhere hears nothing of another restaurant's orders")
        : bad(`realtime handed ${asStaff.seen.length} of another restaurant's orders to a signed-in kitchen`);
      asAnon.seen.length + asAnonTickets.seen.length === 0
        ? ok("nobody at all hears them either")
        : bad(`realtime handed ${asAnon.seen.length + asAnonTickets.seen.length} of another restaurant's orders or tickets to an anonymous listener`);

      if (theirId) await admin.from("orders").delete().eq("id", theirId);

      // The tills read a stock count off every tile and follow it live, so
      // `menu_items` is published now.
      //
      // A diner hearing about the public menu is NOT the thing to worry about:
      // anon already reads those rows, `stock` included, by plain select and on
      // purpose — the checkout tells them "sólo quedan 5" the moment they ask
      // for six. (I built this check the other way round first, called that a
      // leak, and was about to rip the feature out over it.) What has to hold
      // is the same thing as everywhere else: the row belongs to one
      // restaurant, and nobody else's staff hear it.
      // A dish the kitchen can actually READ, or the socket is right to stay
      // silent and this check is measuring nothing. `menu_items` has a public
      // policy — available, on an active menu — and a team policy that stops
      // at manager, so a kitchen login sees a sold-out dish through neither.
      // The alphabetically first one was Apple Pie with `available = false`,
      // and the check spent three runs reporting a working socket as broken.
      const { data: liveMenu } = await admin
        .from("menus").select("id").eq("restaurant_id", mine.id)
        .eq("active", true).is("schedule", null).order("sort_order").limit(1).maybeSingle();
      const { data: dish } = liveMenu
        ? await admin
            .from("menu_items").select("id, stock").eq("restaurant_id", mine.id)
            .eq("menu_id", liveMenu.id).eq("is_addon", false).eq("available", true)
            .order("name").limit(1).maybeSingle()
        : { data: null };
      if (!dish) {
        bad("no dish to change — the stock subscription went unchecked");
      } else {
        const ours = await listen(kitchen, mine.id, "menu_items");
        const bump = async n =>
          admin.from("menu_items").update({ stock: (Number(dish.stock) || 0) + n }).eq("id", dish.id);
        await bump(1);
        await settle(ours.seen, 1, 20000);
        if (ours.seen.length === 0) { await bump(2); await settle(ours.seen, 1, 20000); }
        await kitchen.removeAllChannels();
        ours.seen.length > 0
          ? ok("a stock change reaches the till it belongs to")
          : bad(`the till hears nothing when the stock moves (${ours.status}) — the tiles would go stale`);

        // And the event that matters most: the dish running out. It leaves the
        // public policy the moment `available` goes false, so before the team
        // had a read of its own a cashier heard nothing — not the sell-out and
        // not even the decrements — and the tile sat there saying "quedan 1"
        // for a dish that had gone. The kitchen is not a manager either, which
        // is the point of asking as the kitchen.
        const soldOut = await listen(kitchen, mine.id, "menu_items");
        await admin.from("menu_items")
          .update({ stock: 0, available: false, stock_auto_off: true }).eq("id", dish.id);
        await settle(soldOut.seen, 1, 15000);
        await kitchen.removeAllChannels();
        await admin.from("menu_items")
          .update({ stock: dish.stock, available: true, stock_auto_off: false }).eq("id", dish.id);
        soldOut.seen.length > 0
          ? ok("and the till hears a dish run out, which is when it matters")
          : bad(`the sell-out never reached the till (${soldOut.status}) — the tile keeps offering it`);

        // And the line that actually matters: a dish the neighbour has TAKEN
        // OFF their menu.
        //
        // Their live menu is public — anyone can scan a QR and read it, stock
        // included, and a plain select proves foreign staff may already do
        // exactly that. So hearing those changes is not a finding, and an
        // earlier version of this check called it one. What is private is a
        // dish they have hidden: `available = false` puts it out of reach of a
        // plain select from elsewhere, and realtime has to agree.
        const { data: theirDish } = await admin
          .from("menu_items").select("id, stock, available").eq("restaurant_id", theirs.id)
          .eq("is_addon", false).eq("available", true).order("name").limit(1).maybeSingle();
        if (!theirDish) {
          bad("the neighbour has no dish to hide — realtime went half-checked");
        } else {
          // Hidden BEFORE anybody listens, so the hiding itself is not the
          // event being measured.
          await admin.from("menu_items").update({ available: false }).eq("id", theirDish.id);
          const nosy = await listen(kitchen, theirs.id, "menu_items");
          await admin.from("menu_items")
            .update({ stock: (Number(theirDish.stock) || 0) + 1 }).eq("id", theirDish.id);
          await settle(nosy.seen, 1, 12000);
          await kitchen.removeAllChannels();
          await admin.from("menu_items")
            .update({ stock: theirDish.stock, available: theirDish.available })
            .eq("id", theirDish.id);
          nosy.seen.length === 0
            ? ok("and a dish another restaurant has hidden stays hidden on the socket")
            : bad(`realtime handed ${nosy.seen.length} change(s) to a dish another restaurant had taken off its menu`);
        }

        // Put the shelf back exactly as it was.
        await admin.from("menu_items").update({ stock: dish.stock }).eq("id", dish.id);
      }
    }
    if (ownId) await admin.from("orders").delete().eq("id", ownId);
  }
  // Whatever happened above, nothing of this is left behind.
  await admin.from("orders").delete().eq("note", PROBE);
}

// Support reads its queue and its ten-row history through scoped server
// readers. A signed-in Support session reading these tables directly got raw
// order notes, provider references, the whole payments ledger and the kitchen's
// tickets and calls (sweep-support 5, 2026-12-05).
{
  const support = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    { auth: { persistSession: false, autoRefreshToken: false } });
  const { error: supportErr } = await support.auth.signInWithPassword({ email: DEMO_SUPPORT_EMAIL, password: demo });
  const home = restaurants.find(r => r.name === "Demo Bistro");
  if (supportErr || !home) bad(`the Support read checks did not run — ${supportErr?.message ?? "no Demo Bistro"}`);
  else {
    for (const table of ["orders", "payments", "kitchen_tickets", "kitchen_requests"]) {
      const { count } = await admin.from(table).select("*", { count: "exact", head: true }).eq("restaurant_id", home.id);
      const { data, error } = await support.from(table).select("*").eq("restaurant_id", home.id).limit(1);
      // The seed always has orders and payments; an empty one means this check proved nothing.
      if (!count && (table === "orders" || table === "payments")) bad(`Support ${table} check had no rows to hide — seed is missing them`);
      else if (!count) console.log(`  note     Support ${table}: none on dev to hide`);
      else if (error || !data?.length) ok(`Support cannot read its own restaurant's ${table} directly (${count} exist)`);
      else bad(`Support read its restaurant's ${table} directly`);
    }
    await support.auth.signOut();
  }
}

if (fixture) await fixture.remove();

console.log(failed === 0 ? "\nNothing is exposed.\n" : `\n${failed} PROBLEM(S) — fix before shipping.\n`);
process.exit(failed === 0 ? 0 : 1);
