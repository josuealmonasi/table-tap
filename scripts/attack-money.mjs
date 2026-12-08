import { DEMO_SUPPORT_EMAIL } from "./demo-support-login.mjs";
import { attackSplitSlots } from "./attack-split-slots.mjs";
import { memberFixture } from "./table-member-fixture.mjs";
import { attackTableJoin } from "./attack-table-join.mjs";
import { attackCashShift } from "./attack-cash-shift.mjs";
// ============================================================================
// TableTap — attacking the routes that move money.
//
//   pnpm attack        against the local dev server — never production: every
//                      case plants an order to attack, and production's ledger
//                      is somebody's real accounting.
//
// `pnpm api` proves a legitimate request works and `pnpm rls` proves the
// database refuses a foreign row. Neither asks what happens when somebody who
// IS signed in sends a request they should not — a waiter naming another
// restaurant's table, a kitchen login collecting cash, the same collection
// twice, a tip with six noughts on it.
//
// Every case is judged on EFFECT, never on the absence of an error. A write
// that RLS filters to zero rows returns no error at all, and reading that as
// "allowed" once reported four tables as wide open that were all fine. So the
// ledger is counted before and after, with the secret key, and the question is
// always: did a peso move that should not have?
//
// Nothing it creates is left behind.
// ============================================================================
import { spawnSync } from "node:child_process";
import { createClient } from "@supabase/supabase-js";
import { trackCollectionLogs, clearCollectionLogs } from "./attack-collection-logs.mjs";
import { attackLoyalty } from "./attack-loyalty.mjs";
import { attackAccounts } from "./attack-accounts.mjs";
import { attackStockEmail } from "./attack-stock-email.mjs";
import { attackStock } from "./attack-stock.mjs";
import { attackRefunds } from "./attack-refunds.mjs";
import { attackFeeCeiling } from "./attack-fees.mjs";
import { refuseProduction, watchDevWorker } from "./preflight.mjs";
import { DEV_URL } from "./dev-url.mjs";
import { sessionCookieHeader } from "./session-cookie.mjs";
import { loginSecret } from "./login-secrets.mjs";

refuseProduction("attack", "every case plants an order to attack");
process.loadEnvFile(".env.development.local");
const password = loginSecret("DEMO_PASSWORD");

const base = DEV_URL;
watchDevWorker(base);

const admin = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL,
  process.env.SUPABASE_SECRET_KEY ?? process.env.SUPABASE_SERVICE_ROLE_KEY,
);

let failed = 0;
const ok = m => console.log(`    ok       ${m}`);
const bad = m => { failed++; console.log(`    BAD      ${m}`); };

/** A signed-in browser's cookie, the way the app's own harness makes one. */
async function cookieFor(email) {
  const c = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
  );
  const { data, error } = await c.auth.signInWithPassword({ email, password });
  if (error) throw new Error(`could not sign in as ${email}: ${error.message}`);
  return sessionCookieHeader(data.session, process.env.NEXT_PUBLIC_SUPABASE_URL);
}

async function get(path, cookie) {
  const res = await fetch(`${base}${path}`, { headers: cookie ? { cookie } : {} });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

async function patch(path, body, cookie) {
  const res = await fetch(`${base}${path}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

/** The ids of the orders a table's bill still owes in one currency, as the screen lists them. */
function owedIds(bill, currency) {
  return (bill?.orders ?? []).filter(o => !o.paid && !o.written_off && !o.account_id
    && !["cancelled", "pending_payment"].includes(o.status) && o.currency === currency).map(o => o.id);
}

let phoneMembers = null;
async function post(path, body, cookie) {
  // These older cases test money guards with an admitted diner. Admission
  // attacks below use raw HTTP and never receive fixture approval.
  if (!cookie && phoneMembers && /^\/api\/(bill|split)(\/|$)/.test(path)) {
    cookie = await phoneMembers.cookieFor(path, body);
  }
  if (path === "/api/table-payment/part") {
    const review = await get(`/api/table-bill?tableId=${body.tableId}`, cookie);
    body = { expected: review.body.outstanding?.owed || body.amount, currency: "MXN", orderIds: owedIds(review.body, body.currency ?? "MXN"), ...body };
  } else if (path === "/api/table-payment" && body.tableId && body.expected !== undefined && body.orderIds === undefined) {
    // The orders the dialog showed, as it sends them (sweep-bills 1).
    const review = await get(`/api/table-bill?tableId=${body.tableId}`, cookie);
    body = { ...body, orderIds: owedIds(review.body, body.currency ?? "MXN") };
  }
  const res = await fetch(`${base}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

/** Every peso recorded against a restaurant, however it was recorded. */
async function takings(restaurantId) {
  const { data } = await admin
    .from("payments").select("amount, tip").eq("restaurant_id", restaurantId);
  return (data ?? []).reduce(
    (sum, p) => ({
      amount: sum.amount + Number(p.amount),
      tip: sum.tip + Number(p.tip ?? 0),
      rows: sum.rows + 1,
    }),
    { amount: 0, tip: 0, rows: 0 },
  );
}

console.log("\nAttacking the money routes — development\n");

const { data: restaurants } = await admin.from("restaurants").select("id, name");
const home = restaurants.find(r => r.name === "Demo Bistro") ?? restaurants[0];
const neighbour = restaurants.find(r => r.id !== home.id);
phoneMembers = memberFixture(admin, home.id);
if (!neighbour) {
  console.log("    BAD      only one restaurant exists — cross-tenant cases cannot run\n");
  process.exit(1);
}

const who = {
  waiter: await cookieFor("demo-waiter@tabletap.shop"),
  kitchen: await cookieFor("demo-kitchen@tabletap.shop"),
  cashier: await cookieFor("demo-cashier@tabletap.shop"),
  manager: await cookieFor("demo-manager@tabletap.shop"),
  support: await cookieFor(DEMO_SUPPORT_EMAIL),
};

// A table of our own, made for this and nothing else. Borrowing a real one
// would have meant borrowing its sitting — a table may only have one open at a
// time — and an attack that alters a table the floor is using is an attack on
// the restaurant rather than on the routes.
const MARK = "attack-money";
const collectionLogs = new Set();

/**
 * Everything this gate plants, found by its marker rather than remembered.
 *
 * Each case tidies up after itself — when it finishes. One that throws skips
 * its own tidy-up: a dev worker restarted under the five-at-once collection,
 * `Promise.all` threw, and a MX$200 cash payment stayed behind on a sitting
 * with no order, which the next `pnpm money` would have reported as a real
 * overpayment. Every table a case makes carries the marker in its label, so
 * the sitting, the orders and the money on it are all found from there. Run
 * before planting too, so a run killed outright is cleaned by the next one.
 */
async function sweep() {
  const { data: tables } = await admin.from("restaurant_tables").select("id").like("label", `${MARK}%`);
  const tableIds = (tables ?? []).map(t => t.id);
  const { data: sittings } = tableIds.length
    ? await admin.from("table_sessions").select("id").in("table_id", tableIds)
    : { data: [] };
  const sittingIds = (sittings ?? []).map(s => s.id);
  const { data: marked } = await admin.from("orders").select("id").eq("note", MARK);
  const orderIds = (marked ?? []).map(o => o.id);
  // The ledger first: `payments.order_id` is `on delete set null`, so removing
  // the orders first would cut these loose rather than remove them.
  if (orderIds.length) await admin.from("payments").delete().is("account_id", null).in("order_id", orderIds);
  if (sittingIds.length) {
    await admin.from("payments").delete().is("account_id", null).in("session_id", sittingIds);
    await admin.from("bill_splits").delete().in("session_id", sittingIds);
  }
  await admin.from("payments").delete().is("account_id", null).like("client_ref", `${MARK}%`);
  await admin.from("orders").delete().eq("note", MARK);
  // The last-portion race orders through the route, which writes no marker.
  if (tableIds.length) await admin.from("orders").delete().in("table_id", tableIds);
  if (sittingIds.length) await admin.from("table_sessions").delete().in("id", sittingIds);
  if (tableIds.length) await admin.from("restaurant_tables").delete().in("id", tableIds);
  // The lines those collections wrote, so the drawer and the ledger still
  // agree afterwards. Found by the table's name, which nothing else has.
  await admin.from("user_logs").delete().eq("entity", "bill").like("detail", `table=${MARK}%`);
  // The card reader the Stripe cases lend is given back after their request
  // answers. One that threw never gave it back: the dev server went down under
  // a run, the demo kept `acct_attack`, and the next `pnpm api` sent its
  // "no card reader" cases through to Stripe and failed five of them. A made-up
  // account is never the demo's own, so it comes off here, whatever happened.
  await admin.from("restaurants").update({ stripe_account_id: null, stripe_charges_enabled: false })
    .eq("stripe_account_id", "acct_attack");
  await clearCollectionLogs(admin, home.id, collectionLogs);
}
await sweep();

// The dish the last-portion race sells out, as it was — put back whatever
// happens, or the demo menu loses a dish until the next reseed.
let raced = null;

const { data: table } = await admin
  .from("restaurant_tables").insert({ restaurant_id: home.id, label: MARK })
  .select("id, label").maybeSingle();
if (!table) {
  console.log("    BAD      could not create a table to attack\n");
  process.exit(1);
}
const { data: sitting } = await admin
  .from("table_sessions").insert({ restaurant_id: home.id, table_id: table.id })
  .select("id").maybeSingle();
const { data: order } = await admin.from("orders").insert({
  restaurant_id: home.id, table_id: table.id, table_label: table.label,
  session_id: sitting?.id ?? null, status: "received", paid: false,
  subtotal: 100, service_fee: 0, tip: 0, tax_pct: 0, total: 100, currency: "MXN",
  note: MARK,
  items: [{ itemId: "x", name: "attack fixture", emoji: "x", price: 100, qty: 1, mods: {} }],
}).select("id").maybeSingle();

const { data: theirTable } = await admin
  .from("restaurant_tables").select("id").eq("restaurant_id", neighbour.id)
  .limit(1).maybeSingle();

// A live ticket of the neighbour's, planted rather than borrowed: what they
// happen to have on their board is not something a check may depend on, and
// the ones that fail for having nothing to attack are the ones that pass
// without asking anything.
const { data: theirTicket } = await admin.from("orders").insert({
  restaurant_id: neighbour.id, status: "received", paid: true, subtotal: 11.5,
  service_fee: 0, tip: 0, tax_pct: 0, total: 11.5, currency: "MXN", note: MARK,
  items: [{ itemId: "x", name: "attack fixture", emoji: "x", price: 11.5, qty: 1, mods: {} }],
}).select("id, status").maybeSingle();

try {
  // ── Somebody else's table ───────────────────────────────────────────────
  if (theirTable) {
    const before = await takings(neighbour.id);
    const res = await post(
      "/api/table-payment/part",
      { tableId: theirTable.id, amount: 50, tip: 5, method: "cash", ref: `attack-${Date.now()}` },
      who.waiter,
    );
    const after = await takings(neighbour.id);
    after.rows === before.rows && after.amount === before.amount
      ? ok(`a waiter cannot collect against another restaurant's table (${res.status})`)
      : bad(`a waiter moved ${(after.amount - before.amount).toFixed(2)} into another restaurant`);
  } else {
    bad("the neighbour has no table — the cross-tenant case did not run");
  }

  // ── Somebody else's bill, read rather than collected ────────────────────
  if (theirTable) {
    const res = await get(`/api/table-bill?tableId=${theirTable.id}`, who.waiter);
    const empty = (res.body.orders ?? []).length === 0 && (res.body.outstanding?.owed ?? 0) === 0;
    empty
      ? ok("a waiter cannot read what another restaurant's table owes")
      : bad(`a waiter read ${res.body.orders?.length} order(s) and ${res.body.outstanding?.owed} owed elsewhere`);
  }

  // ── Somebody else's ticket, moved off the pass ──────────────────────────
  {
    const theirs = theirTicket;
    if (theirs) {
      await patch("/api/orders", { id: theirs.id, status: "completed" }, who.waiter);
      const { data: now } = await admin
        .from("orders").select("status").eq("id", theirs.id).maybeSingle();
      now?.status === theirs.status
        ? ok("a waiter cannot move another restaurant's ticket")
        : bad(`a waiter moved another restaurant's ticket to ${now?.status}`);
    } else {
      bad("could not plant the neighbour a ticket — the cross-tenant move did not run");
    }
  }

  // ── The kitchen, which never handles money ──────────────────────────────
  {
    const before = await takings(home.id);
    const res = await post(
      "/api/table-payment/part",
      { tableId: table.id, amount: 10, method: "cash", ref: `attack-k-${Date.now()}` },
      who.kitchen,
    );
    const after = await takings(home.id);
    res.status === 403 && after.rows === before.rows
      ? ok("a kitchen login cannot collect a bill")
      : bad(`a kitchen login collected: ${res.status}, ${after.rows - before.rows} row(s)`);
  }

  // ── Nobody at all ───────────────────────────────────────────────────────
  {
    const before = await takings(home.id);
    const res = await post(
      "/api/table-payment/part",
      { tableId: table.id, amount: 10, method: "cash", ref: `attack-a-${Date.now()}` },
      null,
    );
    const after = await takings(home.id);
    res.status === 403 && after.rows === before.rows
      ? ok("a request with no login cannot collect a bill")
      : bad(`an anonymous request collected: ${res.status}`);
  }

  // ── More than the table owes ────────────────────────────────────────────
  {
    const res = await post(
      "/api/table-payment/part",
      { tableId: table.id, amount: 1_000_000, tip: 999_999, method: "cash",
        ref: `attack-big-${Date.now()}` },
      who.waiter,
    );
    const { data: row } = await admin
      .from("payments").select("amount, tip").eq("session_id", sitting.id)
      .order("created_at", { ascending: false }).limit(1).maybeSingle();
    const { data: after } = await admin
      .from("orders").select("total, tip, paid").eq("id", order.id).maybeSingle();
    // Oversized cash must be refused before anybody takes it, never trimmed.
    res.status === 400 && !row && Number(after?.total) === 100 && after?.paid === false
      ? ok("a mistyped million is refused without changing money or the bill")
      : bad(`a mistyped million changed the bill or recorded ${row?.amount}`);
    // Keep the next case's paid sitting, with a real, reviewed collection.
    const corrected = await post("/api/table-payment/part",
      { tableId: table.id, expected: 100, currency: "MXN", amount: 100, tip: 100, method: "cash", ref: `${MARK}-corrected` },who.waiter);
    if (corrected.status !== 200) bad("the corrected collection was refused");
  }

  // ── The same tap twice ──────────────────────────────────────────────────
  {
    const { data: second } = await admin.from("orders").insert({
      restaurant_id: home.id, table_id: table.id, table_label: table.label,
      session_id: sitting.id, status: "received", paid: false,
      subtotal: 60, service_fee: 0, tip: 0, tax_pct: 0, total: 60, currency: "MXN",
      note: MARK,
      items: [{ itemId: "x", name: "attack fixture", emoji: "x", price: 60, qty: 1, mods: {} }],
    }).select("id").maybeSingle();

    const ref = `attack-dup-${Date.now()}`;
    const before = await takings(home.id);
    const one = await post("/api/table-payment/part",
      { tableId: table.id, amount: 20, method: "cash", ref }, who.waiter);
    const two = await post("/api/table-payment/part",
      { tableId: table.id, amount: 20, method: "cash", ref }, who.waiter);
    if (one.status !== 200) bad(`the first of the two was refused: ${one.status} ${one.body.error ?? ""}`);
    // The repeat may be answered either way, but never by breaking: a 500 here
    // is the dedupe crashing, and the ledger alone would still read clean.
    if (two.status >= 500) bad(`the repeat broke the route: ${two.status} ${two.body.error ?? ""}`);
    const after = await takings(home.id);
    after.rows - before.rows === 1 && Math.abs(after.amount - before.amount - 20) < 0.005
      ? ok("the same collection sent twice lands in the ledger once")
      : bad(`sending it twice added ${after.rows - before.rows} row(s), ${(after.amount - before.amount).toFixed(2)}`);

    const { data: still } = await admin
      .from("orders").select("paid").eq("id", second?.id ?? "").maybeSingle();
    still?.paid === false
      ? ok("and the bill it did not cover stays open")
      : bad("a bill closed on a collection that covered part of it");
  }

  // ── A table owing on two sittings ───────────────────────────────────────
  //
  // An old sitting expires with something still on it and the next party opens
  // another. The waiter settles the table, which is both. Found on a live
  // table: all of it was recorded against one sitting, leaving that one
  // holding money it did not owe and the other marked paid with nothing
  // behind it.
  {
    // Its own table. The cases above leave this one part-collected, and a
    // third sitting in the mix measures something other than what is being
    // asked here.
    const { data: two } = await admin
      .from("restaurant_tables").insert({ restaurant_id: home.id, label: `${MARK}-2` })
      .select("id, label").maybeSingle();
    const { data: stale } = await admin.from("table_sessions").insert({
      restaurant_id: home.id, table_id: two.id,
      closed_at: new Date().toISOString(), close_reason: "expired",
    }).select("id").maybeSingle();
    const { data: old } = await admin.from("orders").insert({
      restaurant_id: home.id, table_id: two.id, table_label: two.label,
      session_id: stale?.id ?? null, status: "received", paid: false,
      subtotal: 40, service_fee: 0, tip: 0, tax_pct: 0, total: 40, currency: "MXN",
      note: MARK,
      items: [{ itemId: "x", name: "attack fixture", emoji: "x", price: 40, qty: 1, mods: {} }],
    }).select("id").maybeSingle();
    const { data: fresh } = await admin.from("table_sessions").insert({
      restaurant_id: home.id, table_id: two.id,
    }).select("id").maybeSingle();
    const { data: recent } = await admin.from("orders").insert({
      restaurant_id: home.id, table_id: two.id, table_label: two.label,
      session_id: fresh?.id ?? null, status: "received", paid: false,
      subtotal: 10, service_fee: 0, tip: 0, tax_pct: 0, total: 10, currency: "MXN",
      note: MARK,
      items: [{ itemId: "x", name: "attack fixture", emoji: "x", price: 10, qty: 1, mods: {} }],
    }).select("id").maybeSingle();

    // 50 of food across two sittings, and 5 of gratuity on top.
    const res = await post("/api/table-payment/part",
      { tableId: two.id, amount: 50, tip: 5, method: "cash", ref: `attack-two-${Date.now()}` },
      who.waiter);

    const money = async id => {
      const { data } = await admin.from("payments").select("amount").eq("session_id", id);
      return Number((data ?? []).reduce((s, p) => s + Number(p.amount), 0).toFixed(2));
    };
    const owed = async id => {
      const { data } = await admin.from("orders").select("total").eq("session_id", id);
      return Number((data ?? []).reduce((s, o) => s + Number(o.total), 0).toFixed(2));
    };
    const [oldGot, oldOwed, newGot, newOwed] = await Promise.all([
      money(stale.id), owed(stale.id), money(fresh.id), owed(fresh.id),
    ]);
    // 40 of food plus the whole 5 of gratuity, which lands on the oldest order.
    oldGot === oldOwed && newGot === newOwed && res.body.settled === true
      ? ok("a collection is shared across the sittings it pays for")
      : bad(`old owed ${oldOwed} got ${oldGot}, new owed ${newOwed} got ${newGot}`);

    // Tidy: the money, then the orders, then the sittings and the table.
    await admin.from("payments").delete().is("account_id", null).in("session_id", [stale.id, fresh.id]);
    await admin.from("orders").delete().in("id", [old?.id, recent?.id].filter(Boolean));
    await admin.from("table_sessions").delete().in("id", [stale.id, fresh.id]);
    await admin.from("restaurant_tables").delete().eq("id", two.id);
  }

  // ── A table dividing its bill is not payable whole ──────────────────────
  //
  // Three phones ordered; two of them agreed to halve it and the split froze.
  // The third never joined, so its screen never hid the whole-bill button —
  // and nothing on the server refused it. Both halves get paid AND the whole
  // bill gets paid: the table is charged twice for one dinner.
  {
    await admin.from("table_sessions").update({ opened_by: null }).eq("id", sitting.id);
    const { data: owed } = await admin
      .from("orders").select("id, total").eq("session_id", sitting.id).eq("paid", false);
    const whole = Number((owed ?? []).reduce((s, o) => s + Number(o.total), 0).toFixed(2));

    const { data: made } = await admin.from("bill_splits").insert({
      restaurant_id: home.id, session_id: sitting.id, shares: 2,
      status: "locked", amount: whole, proposed_by: "attack-a",
      locked_at: new Date().toISOString(),
    }).select("id").maybeSingle();
    await admin.from("bill_split_claims").insert([
      { split_id: made.id, share_no: 0, diner: "attack-a", amount: whole / 2 },
      { split_id: made.id, share_no: 1, diner: "attack-b", amount: whole / 2 },
    ]);

    // Cards ON for this one. With no Stripe account the route refuses every
    // caller at the door, and this case would have passed without ever
    // reaching the question it exists to ask.
    const { data: was } = await admin.from("restaurants")
      .select("stripe_account_id, stripe_charges_enabled").eq("id", home.id).single();
    await admin.from("restaurants")
      .update({ stripe_account_id: "acct_attack", stripe_charges_enabled: true })
      .eq("id", home.id);

    const before = await takings(home.id);
    const res = await post("/api/bill/pay", {
      restaurantId: home.id, tableId: table.id, orderIds: (owed ?? []).map(o => o.id),
    }, null);
    const after = await takings(home.id);
    // 409 and no url. Without the guard it gets past this point and asks
    // Stripe, which refuses the made-up account with a 502 — so the two
    // answers tell the check apart from the bug it is looking for.
    res.status === 409 && !res.body.url && after.rows === before.rows
      ? ok("a diner cannot pay the whole bill while the table is dividing it")
      : bad(`the online bill route answered ${res.status}${res.body.url ? " with a checkout url" : ""} on a locked split`);

    await admin.from("restaurants").update({
      stripe_account_id: was.stripe_account_id,
      stripe_charges_enabled: was.stripe_charges_enabled,
    }).eq("id", home.id);
    await admin.from("bill_split_claims").delete().eq("split_id", made.id);
    await admin.from("bill_splits").delete().eq("id", made.id);
  }

  // ── A share cannot be paid into a bill that has already been settled ────
  //
  // The share is the amount frozen when the table agreed, and nothing about it
  // knows what has happened since. A waiter takes the cash, the sitting closes
  // — and a diner who had not got round to their share could still be charged
  // for it. Their money, for food nobody owes for any more.
  {
    const { data: spare } = await admin.from("restaurant_tables")
      .insert({ restaurant_id: home.id, label: `${MARK}-settled` }).select("id").maybeSingle();
    const { data: sat } = await admin.from("table_sessions")
      .insert({ restaurant_id: home.id, table_id: spare.id }).select("id").maybeSingle();
    // Already paid for: the bill is gone, the sitting is closed.
    await admin.from("orders").insert({
      restaurant_id: home.id, table_id: spare.id, table_label: `${MARK}-settled`,
      session_id: sat.id, items: [], subtotal: 80, total: 80, currency: "MXN",
      status: "completed", paid: true, note: MARK,
    });
    await admin.from("table_sessions")
      .update({ closed_at: new Date().toISOString(), close_reason: "settled" }).eq("id", sat.id);

    const { data: stale } = await admin.from("bill_splits").insert({
      restaurant_id: home.id, session_id: sat.id, shares: 2, status: "locked",
      amount: 80, proposed_by: "attack-a", locked_at: new Date().toISOString(),
    }).select("id").maybeSingle();
    await admin.from("bill_split_claims").insert([
      { split_id: stale.id, share_no: 0, diner: "attack-a", amount: 40, paid_at: new Date().toISOString() },
      { split_id: stale.id, share_no: 1, diner: "attack-b", amount: 40 },
    ]);

    // Cards ON, for the same reason as the case above: with no Stripe account
    // the route refuses everyone at the door and this would pass without ever
    // asking its question.
    const { data: was } = await admin.from("restaurants")
      .select("stripe_account_id, stripe_charges_enabled").eq("id", home.id).single();
    await admin.from("restaurants")
      .update({ stripe_account_id: "acct_attack", stripe_charges_enabled: true })
      .eq("id", home.id);

    const before = await takings(home.id);
    const res = await post("/api/split/pay", {
      splitId: stale.id, sessionId: sat.id, diner: "attack-b",
      restaurantId: home.id, tableId: spare.id, ownOrderIds: [],
    }, null);
    const after = await takings(home.id);
    await admin.from("restaurants").update({
      stripe_account_id: was.stripe_account_id,
      stripe_charges_enabled: was.stripe_charges_enabled,
    }).eq("id", home.id);
    res.status === 409 && !res.body.url && after.rows === before.rows
      ? ok("a share cannot be charged for a bill that is already settled")
      : bad(`the share route answered ${res.status}${res.body.url ? " with a checkout url" : ""} on a settled bill`);

    await admin.from("bill_split_claims").delete().eq("split_id", stale.id);
    await admin.from("bill_splits").delete().eq("id", stale.id);
    await admin.from("orders").delete().eq("session_id", sat.id);
    await admin.from("table_sessions").delete().eq("id", sat.id);
    await admin.from("restaurant_tables").delete().eq("id", spare.id);
  }

  // ── Cash at the table ends the division of that bill ────────────────────
  //
  // A share is frozen when the table agrees and nothing about it moves again.
  // A waiter then takes part of the bill in cash: the sitting stays open —
  // `close_session_if_clear` only closes when the whole thing is covered — so
  // the split stays locked and every share is still the figure it was. MX$200
  // divided two ways, MX$120 taken at the table, both halves still chargeable:
  // MX$320 collected for a MX$200 dinner.
  {
    const { data: spare } = await admin.from("restaurant_tables")
      .insert({ restaurant_id: home.id, label: `${MARK}-part` }).select("id").maybeSingle();
    const { data: sat } = await admin.from("table_sessions")
      .insert({ restaurant_id: home.id, table_id: spare.id }).select("id").maybeSingle();
    await admin.from("orders").insert({
      restaurant_id: home.id, table_id: spare.id, table_label: `${MARK}-part`,
      session_id: sat.id, items: [], subtotal: 200, total: 200, currency: "MXN",
      status: "ready", paid: false, note: MARK,
    });
    const { data: frozen } = await admin.from("bill_splits").insert({
      restaurant_id: home.id, session_id: sat.id, shares: 2, status: "locked",
      amount: 200, proposed_by: "attack-a", locked_at: new Date().toISOString(),
    }).select("id").maybeSingle();
    await admin.from("bill_split_claims").insert([
      { split_id: frozen.id, share_no: 0, diner: "attack-a", amount: 100 },
      { split_id: frozen.id, share_no: 1, diner: "attack-b", amount: 100 },
    ]);

    // The waiter takes MX$120 of it at the table, through the calculator.
    const took = await post("/api/table-payment/part",
      { tableId: spare.id, amount: 120, method: "cash", ref: `${MARK}-part-${Date.now()}` },
      who.waiter);

    const { data: now } = await admin.from("bill_splits")
      .select("status").eq("id", frozen.id).single();
    took.status === 200 && now.status !== "locked"
      ? ok("cash at the table ends the division of that bill")
      : bad(`the waiter collected (${took.status}) and the split is still "${now.status}"`);

    // And the share that outlived it cannot be charged. Cards on, or the route
    // refuses at the door and this proves nothing.
    const { data: was } = await admin.from("restaurants")
      .select("stripe_account_id, stripe_charges_enabled").eq("id", home.id).single();
    await admin.from("restaurants")
      .update({ stripe_account_id: "acct_attack", stripe_charges_enabled: true })
      .eq("id", home.id);
    const before = await takings(home.id);
    const res = await post("/api/split/pay", {
      splitId: frozen.id, sessionId: sat.id, diner: "attack-b",
      restaurantId: home.id, tableId: spare.id, ownOrderIds: [],
    }, null);
    const after = await takings(home.id);
    await admin.from("restaurants").update({
      stripe_account_id: was.stripe_account_id,
      stripe_charges_enabled: was.stripe_charges_enabled,
    }).eq("id", home.id);
    // 409 is the refusal. Without it the route gets all the way to Stripe,
    // which turns the made-up account down with a 502 — so the two answers
    // tell the guard apart from the bug it is looking for.
    res.status === 409 && !res.body.url && after.rows === before.rows
      ? ok("and the share frozen before it cannot be charged")
      : bad(`the share route answered ${res.status}${res.body.url ? " with a checkout url" : ""} after the waiter took the cash`);

    await admin.from("payments").delete().is("account_id", null).eq("session_id", sat.id);
    await admin.from("bill_split_claims").delete().eq("split_id", frozen.id);
    await admin.from("bill_splits").delete().eq("id", frozen.id);
    await admin.from("orders").delete().eq("session_id", sat.id);
    await admin.from("table_sessions").delete().eq("id", sat.id);
    await admin.from("restaurant_tables").delete().eq("id", spare.id);
    await admin.from("user_logs").delete()
      .eq("restaurant_id", home.id).eq("entity", "bill").eq("action", "collected")
      .like("detail", `table=${MARK}-part%`);
  }

  // ── Six people going for the last portion at once ───────────────────────
  //
  // `reserve_stock` takes `for update` on the rows it is about to spend, which
  // is the right shape — but "the right shape" is what the collection path
  // looked like too, and that one sold MX$400 of a MX$200 bill. Overselling
  // food is the same failure wearing a different hat: somebody is promised a
  // dish the kitchen cannot make, and the floor finds out in front of them.
  //
  // This one passed the day it was written, which is worth saying plainly: it
  // is here to keep an answer that is already right.
  {
    const { data: liveMenu } = await admin.from("menus").select("id")
      .eq("restaurant_id", home.id).eq("active", true).is("schedule", null)
      .order("sort_order").limit(1).maybeSingle();
    const { data: dish } = liveMenu
      ? await admin.from("menu_items")
          .select("id, name, price, emoji, stock, available")
          .eq("restaurant_id", home.id).eq("menu_id", liveMenu.id)
          .eq("is_addon", false).eq("available", true).order("name").limit(1).maybeSingle()
      : { data: null };

    if (!dish) {
      bad("no dish on a serving menu — the last-portion race went unchecked");
    } else {
      const { data: spare } = await admin.from("restaurant_tables")
        .insert({ restaurant_id: home.id, label: `${MARK}-stock` }).select("id").maybeSingle();
      raced = dish;
      await admin.from("menu_items")
        .update({ stock: 1, available: true, stock_auto_off: false }).eq("id", dish.id);

      const line = {
        itemId: dish.id, name: dish.name, emoji: dish.emoji ?? "\u{1F37D}",
        price: Number(dish.price), qty: 1, mods: {},
      };
      const shots = await Promise.all([...Array(6)].map(() =>
        post("/api/table-order", { tableId: spare.id, items: [line], ref: crypto.randomUUID() }, who.waiter)));

      const { data: after } = await admin.from("menu_items")
        .select("stock, available").eq("id", dish.id).single();
      const sold = shots.filter(s => s.status === 200).length;

      sold <= 1 && Number(after.stock) >= 0
        ? ok("six at once for the last portion sell it once")
        : bad(`${sold} sales of one portion, stock left at ${after.stock}`);

      // And the dish takes itself off the menu rather than sitting there at zero.
      Number(after.stock) === 0 && after.available === false
        ? ok("and the dish comes off the menu when it runs out")
        : bad(`stock ${after.stock} but available=${after.available}`);

      await admin.from("orders").delete().eq("table_id", spare.id);
      await admin.from("table_sessions").delete().eq("table_id", spare.id);
      await admin.from("restaurant_tables").delete().eq("id", spare.id);
      await admin.from("menu_items").update({
        stock: dish.stock, available: dish.available, stock_auto_off: false,
      }).eq("id", dish.id);
      await admin.from("notifications")
        .delete().eq("restaurant_id", home.id).eq("kind", "out_of_stock");
    }
  }

  // ── Two waiters, one table, the same instant ────────────────────────────
  //
  // The calculator read what was owed, capped the amount against that, and
  // inserted — three steps with nothing holding the table still between the
  // first and the last. Two requests both read MX$200 owing and both recorded
  // it: MX$400 taken for a MX$200 dinner. Five at once took MX$800.
  //
  // `client_ref` never caught it and was never going to: that guards ONE
  // collection retried, and these are collections that genuinely differ.
  {
    const { data: spare } = await admin.from("restaurant_tables")
      .insert({ restaurant_id: home.id, label: `${MARK}-race` }).select("id, label").maybeSingle();
    const { data: sat } = await admin.from("table_sessions")
      .insert({ restaurant_id: home.id, table_id: spare.id }).select("id").maybeSingle();
    await admin.from("orders").insert({
      restaurant_id: home.id, table_id: spare.id, table_label: spare.label,
      session_id: sat.id, items: [], subtotal: 200, total: 200, currency: "MXN",
      status: "ready", paid: false, note: MARK,
    });

    // Five at once, each asking for the whole bill, each with its own
    // reference so the duplicate guard cannot be what saves us.
    const shots = await Promise.all([...Array(5)].map((_, i) =>
      post("/api/table-payment/part",
        { tableId: spare.id, amount: 200, method: "cash", ref: `${MARK}-race-${i}` },
        who.waiter)));

    const { data: rows } = await admin.from("payments").select("amount").eq("session_id", sat.id);
    const got = Number((rows ?? []).reduce((sum, p) => sum + Number(p.amount), 0).toFixed(2));
    const ok200 = shots.filter(s => s.status === 200).length;

    got <= 200
      ? ok(`five collections at once take no more than the bill (MX$${got} of MX$200)`)
      : bad(`MX$${got} collected on a MX$200 bill by ${ok200} simultaneous requests`);

    // And the losers are told they lost, rather than handed a server error.
    shots.every(s => [200, 409].includes(s.status))
      ? ok("and the ones that lost the race are told the bill is covered")
      : bad(`a lost race answered ${shots.map(s => s.status).join("/")} — 500 is not an answer`);

    await admin.from("payments").delete().is("account_id", null).eq("session_id", sat.id);
    await admin.from("orders").delete().eq("session_id", sat.id);
    await admin.from("table_sessions").delete().eq("id", sat.id);
    await admin.from("restaurant_tables").delete().eq("id", spare.id);
    await admin.from("user_logs").delete()
      .eq("restaurant_id", home.id).eq("entity", "bill")
      .like("detail", `table=${MARK}-race%`);
  }

  // ── Two waiters settle the whole table at the same instant ──────────────
  //
  // "Pagó en efectivo" marked the orders paid and then wrote the ledger, two
  // writes with nothing tying them together. `settle_orders` makes them one,
  // under the orders' row locks: the first tap records the bill, every other
  // finds it no longer owed and records nothing.
  {
    const { data: spare } = await admin.from("restaurant_tables")
      .insert({ restaurant_id: home.id, label: `${MARK}-settle` }).select("id, label").maybeSingle();
    const { data: sat } = await admin.from("table_sessions")
      .insert({ restaurant_id: home.id, table_id: spare.id }).select("id").maybeSingle();
    await admin.from("orders").insert({
      restaurant_id: home.id, table_id: spare.id, table_label: spare.label,
      session_id: sat.id, items: [], subtotal: 200, total: 200, currency: "MXN",
      status: "ready", paid: false, note: MARK,
    });

    // A tab from before the reviewed balance asks without saying what it saw.
    // It used to record whatever the table owed on arrival (audit L, 1).
    const blind = await post("/api/table-payment", { tableId: spare.id, settlement: "cash" }, who.waiter);
    const { count: blindRows } = await admin.from("payments").select("id", { count: "exact", head: true }).eq("session_id", sat.id);
    blind.status === 409 && blindRows === 0
      ? ok("a table collected without the balance its screen showed records nothing (409)")
      : bad(`an unreviewed table collection answered ${blind.status} and left ${blindRows} payment(s)`);

    // Each waiter's own tap, as the dialog sends it: the MX$200 they saw.
    const shots = await trackCollectionLogs(admin,
      { restaurantId: home.id, actor: "demo-waiter@tabletap.shop", amount: 200 }, collectionLogs,
      () => Promise.all([...Array(5)].map(() =>
        post("/api/table-payment", { tableId: spare.id, settlement: "cash", expected: 200, currency: "MXN", ref: crypto.randomUUID() }, who.waiter))));

    const { data: rows } = await admin.from("payments").select("amount").eq("session_id", sat.id);
    const got = Number((rows ?? []).reduce((sum, p) => sum + Number(p.amount), 0).toFixed(2));
    const { count: unpaid } = await admin.from("orders").select("id", { count: "exact", head: true })
      .eq("session_id", sat.id).eq("paid", false);

    got === 200 && unpaid === 0
      ? ok("five settles at once record the bill once (MX$200 of MX$200), and it is paid")
      : bad(`five settles at once recorded MX$${got} on a MX$200 bill, ${unpaid} order(s) left unpaid`);
    shots.every(s => [200, 409].includes(s.status)) && shots.filter(s => s.status === 200).length === 1
      ? ok("and exactly one of them is told it settled; the rest are told the bill is not owed")
      : bad(`settling at once answered ${shots.map(s => s.status).join("/")}`);

    await admin.from("payments").delete().is("account_id", null).eq("session_id", sat.id);
    await admin.from("orders").delete().eq("session_id", sat.id);
    await admin.from("table_sessions").delete().eq("id", sat.id);
    await admin.from("restaurant_tables").delete().eq("id", spare.id);
    await admin.from("user_logs").delete()
      .eq("restaurant_id", home.id).eq("entity", "bill")
      .like("detail", `table=${MARK}-settle%`);
    await clearCollectionLogs(admin, home.id, collectionLogs);
  }

  // ── A card payment that lands on a bill already paid in cash ────────────
  //
  // A waiter took cash for the table while a diner was on Stripe's page. The
  // webhook's update matched nothing and the card money was recorded nowhere:
  // the diner paid twice and nobody was told. It is kept as a refund due now,
  // out of the ledger (it is not the table's money), and the bell says so.
  // Delivered here the way the webhook delivers it, through the function.
  {
    const { data: spare } = await admin.from("restaurant_tables")
      .insert({ restaurant_id: home.id, label: `${MARK}-twice` }).select("id, label").maybeSingle();
    const { data: sat } = await admin.from("table_sessions")
      .insert({ restaurant_id: home.id, table_id: spare.id }).select("id").maybeSingle();
    const order = (total, note) => admin.from("orders").insert({
      restaurant_id: home.id, table_id: spare.id, table_label: spare.label,
      session_id: sat.id, items: [], subtotal: total, total, currency: "MXN",
      status: "ready", paid: false, note,
    }).select("id").maybeSingle();
    const { data: byCard } = await order(80, MARK);
    const intentFor = what => `pi_${MARK}_${what}_${sat.id.slice(0, 8)}`;
    const card = (orders, charged, intent) => admin.rpc("settle_card_orders_v2", {
      p_orders: orders, p_intent: intent, p_tip: 0, p_tip_order: null, p_status: null, p_charged: charged,
    });

    // The control: a card payment for an order nobody else settled is recorded, and owes nothing back.
    await card([byCard.id], 80, intentFor("ok"));
    const { data: okRows } = await admin.from("payments").select("amount").eq("stripe_payment_intent", intentFor("ok"));
    const { count: okDue } = await admin.from("refunds_due").select("id", { count: "exact", head: true })
      .eq("stripe_payment_intent", intentFor("ok"));
    okRows?.length === 1 && Number(okRows[0].amount) === 80 && okDue === 0
      ? ok("a card payment for an order still owed is recorded, and nothing is owed back")
      : bad(`a plain card payment recorded ${JSON.stringify(okRows)} and flagged ${okDue} refund(s)`);

    // The money taken twice: cash at the table, then the card payment arrives.
    const { data: twice } = await order(150, MARK);
    const cash = await trackCollectionLogs(admin,
      { restaurantId: home.id, actor: "demo-waiter@tabletap.shop", amount: 150 }, collectionLogs,
      () => post("/api/table-payment", { tableId: spare.id, settlement: "cash", expected: 150, currency: "MXN", ref: crypto.randomUUID() }, who.waiter));
    await card([twice.id], 150, intentFor("twice"));
    await card([twice.id], 150, intentFor("twice")); // Stripe sends it again
    const [{ data: cardRows }, { data: due }, { count: told }] = await Promise.all([
      admin.from("payments").select("amount").eq("stripe_payment_intent", intentFor("twice")),
      admin.from("refunds_due").select("amount, order_ids").eq("stripe_payment_intent", intentFor("twice")),
      admin.from("notifications").select("id", { count: "exact", head: true })
        .eq("restaurant_id", home.id).eq("kind", "refund_due").eq("data->>table", spare.label),
    ]);
    cash.status === 200 && (cardRows ?? []).length === 0 && due?.length === 1 &&
      Number(due[0].amount) === 150 && due[0].order_ids.includes(twice.id) && told === 1
      ? ok("a card payment on a bill already paid in cash is kept as MX$150 to refund, once, and the bell says so")
      : bad(`card on a paid bill: cash ${cash.status}, ${cardRows?.length} card payment(s) in the ledger, ` +
          `refund ${JSON.stringify(due)}, ${told} notification(s)`);

    await admin.from("refunds_due").delete().in("stripe_payment_intent", [intentFor("ok"), intentFor("twice")]);
    await admin.from("notifications").delete().eq("restaurant_id", home.id).eq("kind", "refund_due").eq("data->>table", spare.label);
    await admin.from("payments").delete().is("account_id", null).eq("session_id", sat.id);
    await admin.from("orders").delete().eq("session_id", sat.id);
    await admin.from("table_sessions").delete().eq("id", sat.id);
    await admin.from("restaurant_tables").delete().eq("id", spare.id);
    await admin.from("user_logs").delete()
      .eq("restaurant_id", home.id).eq("entity", "bill")
      .like("detail", `table=${MARK}-twice%`);
    await clearCollectionLogs(admin, home.id, collectionLogs);
  }

  // ── A bill the waiter opened is not payable online ──────────────────────
  {
    // Open, as the case says: the blocks above settle this table, which closes
    // its sitting, and a closed sitting is refused at the door (the phone is a
    // stranger to it) before the waiter's bill is ever asked about.
    await admin.from("table_sessions")
      .update({ opened_by: "demo-waiter@tabletap.shop", closed_at: null, close_reason: null }).eq("id", sitting.id);
    const { data: owed } = await admin
      .from("orders").select("id").eq("session_id", sitting.id).eq("paid", false);
    const before = await takings(home.id);
    const res = await post("/api/bill/pay", {
      restaurantId: home.id, tableId: table.id, orderIds: (owed ?? []).map(o => o.id),
    }, null);
    const after = await takings(home.id);
    res.status === 409 && !res.body.url && after.rows === before.rows
      ? ok("a diner cannot pay online for a bill the waiter opened")
      : bad(`the online bill route answered ${res.status}${res.body.url ? " with a checkout url" : ""}`);

    const split = await post("/api/split", {
      sessionId: sitting.id, diner: "attack", restaurantId: home.id,
      tableId: table.id, shares: 2,
    }, null);
    const { count } = await admin
      .from("bill_splits").select("id", { count: "exact", head: true })
      .eq("session_id", sitting.id);
    split.status === 409 && (count ?? 0) === 0
      ? ok("and nobody can divide it on their phone either")
      : bad(`the split route answered ${split.status} and left ${count} split(s)`);
  }

  await attackTableJoin({ admin, base, who, home, ok, bad });

  await attackStock({ admin, ok, bad });
  await attackStockEmail({ admin, base, who, home, neighbour, ok, bad });
  await attackCashShift({ ok, bad });

  // ── The visit card ─────────────────────────────────────────────────────
  // Not money in the till, but a free meal is: another restaurant's card, the
  // kitchen, and two people at once, each judged by the rows that changed.
  console.log("\n  The visit card\n");
  await attackLoyalty({ admin, post, who, home, ok, bad });

  // Credit: food on an account nobody may charge, past its ceiling, or one
  // balance collected twice.
  console.log("\n  Customer accounts\n");
  await attackAccounts({ admin, post, who, home, neighbour, ok, bad });

  // A diner's money waiting to go back to their card: given back only by the
  // restaurant it belongs to, and only by somebody who may move money.
  console.log("\n  Refunds due\n");
  await attackRefunds({ admin, post, who, home, neighbour, ok, bad });

  // The month's fee ceiling: diners at once never take more than it allows.
  console.log("\n  The month's fee ceiling\n");
  await attackFeeCeiling({ admin, home, ok, bad });
  await attackSplitSlots({ admin, post, who, home, neighbour, ok, bad });
} finally {
  try { await phoneMembers.cleanup(); }
  finally {
    try { await sweep(); }
    finally {
      if (raced) {
        await admin.from("menu_items").update({
          stock: raced.stock, available: raced.available, stock_auto_off: false,
        }).eq("id", raced.id);
        await admin.from("notifications")
          .delete().eq("restaurant_id", home.id).eq("kind", "out_of_stock");
      }
    }
  }
}

// The effect checks must leave the same accounting they started with. A
// cleanup that deleted a test receipt but missed its activity once passed.
const reconciliation = spawnSync(process.execPath, ["scripts/money-check.mjs"], { stdio: "inherit", timeout: 120000 });
if (reconciliation.error || reconciliation.status !== 0) bad("the ledger does not reconcile after attack cleanup");
else ok("the ledger still reconciles after attack cleanup");

console.log(
  failed === 0
    ? "\nNo peso moved that should not have.\n"
    : `\n${failed} PROBLEM(S) — fix before shipping.\n`,
);
process.exit(failed === 0 ? 0 : 1);
