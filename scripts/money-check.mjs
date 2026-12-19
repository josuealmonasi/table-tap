import { checkSplitSlots } from "./money-split-slots.mjs";
// ============================================================================
// The ledger and the boolean have to tell the same story.
//
// `orders.paid` says an order is settled; `payments` says money arrived. Two
// records of one fact is the shape of every bug this app has had, so this is
// the thing that notices when they drift — a paid order nobody was charged
// for, a payment for more than the order was worth, or money against an order
// that is not paid.
//
// Reads only. Add `--prod` to ask production the same question.
// ============================================================================
import { checkDisputes } from "./money-disputes.mjs";
import { checkAccountJournal } from "./money-account-journal.mjs";
import { checkAllocations } from "./money-allocations.mjs";
import { checkStockReturns } from "./money-stock.mjs";
import { checkDrawer } from "./money-drawer.mjs";
import { checkPickups } from "./money-pickup.mjs";
import { checkSaldo } from "./money-saldo.mjs";
import { checkSaldoLoads } from "./money-saldo-loads.mjs";
import { checkSaldoSpend } from "./money-saldo-spend.mjs";
import { checkSaldoReturns } from "./money-saldo-returns.mjs";
import { checkSaldoRefunds } from "./money-saldo-refunds.mjs";
import { checkSaldoClawbacks } from "./money-saldo-clawbacks.mjs";
import { createClient } from "@supabase/supabase-js";
import { join } from "node:path";

const prod = process.argv.includes("--prod");
process.loadEnvFile(join(process.cwd(), prod ? ".env.production.local" : ".env.development.local"));

const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SECRET_KEY);
const CENT = 0.011; // a cent of slack, for rounding that happened elsewhere

let failed = 0;
const ok = w => console.log(`    ok       ${w}`);
const bad = w => { failed++; console.log(`    BAD      ${w}`); };

console.log(`\nMoney — ${prod ? "production" : "development"}\n`);

/**
 * Every row of a read, page by page until one comes back empty.
 *
 * The server stops each read at its row cap and says nothing: a ledger read
 * whole is the first thousand payments of it, and a reconciliation of part of
 * the ledger reports success over what it never looked at. Each read is
 * ordered on its id so the pages do not overlap.
 */
async function all(build) {
  const rows = [];
  for (;;) {
    const { data, error } = await build().order("id").range(rows.length, rows.length + 999);
    if (error) return { data: null, error };
    if (!data?.length) return { data: rows, error: null };
    rows.push(...data);
  }
}

const { data: orders, error: oErr } = await all(() => db
  .from("orders")
  .select("id, restaurant_id, total, tip, paid, written_off, status, session_id, account_id"));
if (oErr) { console.log(`  cannot read orders: ${oErr.message}`); process.exit(1); }

const { data: payments, error: pErr } = await all(() => db
  .from("payments")
  .select("id, restaurant_id, order_id, session_id, account_id, amount, tip, allocation_version, allocation_quality, allocation_origin, breakdown_unknown, unallocated_amount, unallocated_tip"));
if (pErr) { console.log(`  cannot read payments: ${pErr.message}`); process.exit(1); }

const attribution = await checkAllocations(db, all, orders, payments, { ok, bad });
const paidFor = new Map();
/**
 * Money that belongs to a sitting rather than to any one order.
 *
 * A share of a divided bill is the obvious case — a third of MX$100 across
 * orders of 60 and 40 is an amount that belongs to neither — and a waiter
 * taking part of a table's bill is the same thing. The orders it settles are
 * marked paid together when the sitting is covered, and none of them carries a
 * payment of its own.
 *
 * This used to be skipped outright, which meant the check below saw those
 * orders as settled with no money behind them. It never fired, because no
 * table had ever finished dividing a bill; the first one to do it would have
 * failed the money gate for doing nothing wrong.
 */
const paidForSitting = new Map();
/**
 * Money that belongs to a customer account: one payment for everything it
 * owed, which marks all of those orders paid and carries none of them.
 */
const paidForAccount = new Map();
for (const p of payments.filter(p => p.allocation_version === 0 || p.allocation_quality === "unresolved")) {
  if (p.order_id) {
    paidFor.set(p.order_id, (paidFor.get(p.order_id) ?? 0) + Number(p.amount));
  } else if (p.session_id) {
    paidForSitting.set(p.session_id, (paidForSitting.get(p.session_id) ?? 0) + Number(p.amount));
  } else if (p.account_id) {
    paidForAccount.set(p.account_id, (paidForAccount.get(p.account_id) ?? 0) + Number(p.amount));
  }
}

// 0. Every payment belongs to something.
//
// The reconciliation below sorts payments into two buckets — attached to an
// order, or attached to a sitting — and a row with NEITHER fell between them
// and was counted by nothing. Money in the ledger attributable to no order and
// no table is exactly what this check exists to find, and it was the one shape
// it could not see. `payments.order_id` is `on delete set null`, so deleting an
// order is all it takes to make one.
const orphans = payments.filter(p => !p.order_id && !p.session_id && !p.account_id);
orphans.length === 0
  ? ok(`every payment belongs to an order, a sitting or an account (${payments.length} checked)`)
  : bad(
      `${orphans.length} payment(s) attached to nothing — ` +
        orphans.slice(0, 3).map(p => `${p.id.slice(0, 8)} ${p.amount}`).join(", "),
    );

// 1. Every settled order has money behind it — its own, or its sitting's.
const settled = orders.filter(o => !attribution.modern.has(o.id) && o.paid && !o.written_off && Number(o.total) > 0);
const backed = o =>
  paidFor.has(o.id) ||
  (o.account_id && paidForAccount.has(o.account_id)) ||
  (o.session_id && paidForSitting.has(o.session_id));
const unbacked = settled.filter(o => !backed(o));
unbacked.length === 0
  ? ok(`every settled order has a payment (${settled.length} checked)`)
  : bad(`${unbacked.length} settled order(s) with no payment: ${unbacked.slice(0, 3).map(o => o.id.slice(0, 8)).join(", ")}`);

// 1b. And a sitting paid that way was paid in full: the orders it covers add
// up to no more than the money against it. Per-order attribution cannot say
// this, which is exactly why it has to be said here.
//
// An order moved onto a customer account keeps the sitting it was ordered at,
// but it is the account's debt and is paid through the account (1d below).
// Counted here, every table that sent an order to an account read short by
// exactly that order.
const sittingOwed = new Map();
for (const o of settled) {
  if (attribution.modern.has(o.id) || !o.session_id || paidFor.has(o.id) || o.account_id) continue;
  sittingOwed.set(o.session_id, (sittingOwed.get(o.session_id) ?? 0) + Number(o.total));
}
const shortSittings = [...sittingOwed.entries()].filter(
  ([id, owed]) => (paidForSitting.get(id) ?? 0) + CENT < owed,
);
shortSittings.length === 0
  ? ok(`every sitting settled as a whole is covered (${sittingOwed.size} checked)`)
  : bad(
      `${shortSittings.length} sitting(s) marked paid for more than was collected: ` +
        shortSittings.slice(0, 3).map(([id, owed]) => `${id.slice(0, 8)} owed ${owed.toFixed(2)} got ${(paidForSitting.get(id) ?? 0).toFixed(2)}`).join("; "),
    );

// 1c. And never MORE than the orders it could be paying for. The other
// direction, because double-counting is the one that flatters the takings: a
// schema backfill invented a payment for every paid order that had none, which
// is exactly the shape of an order settled as part of a table — and the first
// table ever settled in parts read as MX$197.56 against MX$98.78 of food.
//
// Counted over every order on the sitting, whatever state it is in: a table
// half way through paying has collections against orders still unpaid, and one
// that was written off after paying something still had food to pay for.
const sittingHolds = new Map();
for (const o of orders) {
  if (attribution.modern.has(o.id) || !o.session_id || paidFor.has(o.id) || o.account_id) continue;
  sittingHolds.set(o.session_id, (sittingHolds.get(o.session_id) ?? 0) + Number(o.total));
}
const overpaid = [...paidForSitting.entries()].filter(
  ([id, got]) => got > (sittingHolds.get(id) ?? 0) + CENT,
);
overpaid.length === 0
  ? ok(`no sitting holds more money than it owed (${paidForSitting.size} checked)`)
  : bad(
      `${overpaid.length} sitting(s) with more against them than they owed: ` +
        overpaid.slice(0, 3).map(([id, got]) => `${id.slice(0, 8)} owed ${(sittingHolds.get(id) ?? 0).toFixed(2)} got ${got.toFixed(2)}`).join("; "),
    );

// 1d. A customer account paid what its paid orders came to — no more, no
// less. Each payment is the whole balance at the time (the tip rides on an
// order's total and on the payment alike), so the two sums are one number.
const accountOrders = new Map();
for (const o of orders) {
  if (attribution.modern.has(o.id) || !o.account_id || !o.paid || o.status === "cancelled") continue;
  accountOrders.set(o.account_id, (accountOrders.get(o.account_id) ?? 0) + Number(o.total));
}
const accountIds = new Set([...accountOrders.keys(), ...paidForAccount.keys()]);
const accountDrift = [...accountIds]
  .map(id => ({ id, owed: accountOrders.get(id) ?? 0, got: paidForAccount.get(id) ?? 0 }))
  .filter(({ owed, got }) => Math.abs(owed - got) > CENT);
accountDrift.length === 0
  ? ok(`every customer account was paid what its orders came to (${accountIds.size} checked)`)
  : bad(
      `${accountDrift.length} account(s) whose payments and paid orders disagree: ` +
        accountDrift.slice(0, 3).map(({ id, owed, got }) => `${id.slice(0, 8)} orders ${owed.toFixed(2)} paid ${got.toFixed(2)}`).join("; "),
    );

// 2. And the right amount of it.
const wrong = settled.filter(o => paidFor.has(o.id) && Math.abs(paidFor.get(o.id) - Number(o.total)) > CENT);
wrong.length === 0
  ? ok("every settled order is paid for its own total")
  : bad(`${wrong.length} order(s) paid an amount that is not their total: ${wrong.slice(0, 3).map(o => `${o.id.slice(0, 8)} owed ${o.total} got ${paidFor.get(o.id)}`).join("; ")}`);

// 3. Nothing was charged for an order that is not settled.
const byId = new Map(orders.map(o => [o.id, o]));
const ghosts = [...paidFor.keys()].filter(id => {
  const o = byId.get(id);
  return o && !o.paid && o.status !== "cancelled";
});
ghosts.length === 0
  ? ok("no payment against an unsettled order")
  : bad(`${ghosts.length} payment(s) against an order that is not paid: ${ghosts.slice(0, 3).map(i => i.slice(0, 8)).join(", ")}`);

// 4. Nothing negative or free ever got in.
const nonsense = payments.filter(p => !(Number(p.amount) > 0));
nonsense.length === 0
  ? ok("every payment is a real amount")
  : bad(`${nonsense.length} payment(s) of zero or less`);

// ── The drawer ──────────────────────────────────────────────────────────────
//
// The corte a cashier signs is built from `user_logs`; the ledger an owner
// audits is `payments`. One route writes both, in the same request, and until
// now nothing compared them — so the two records of one night's cash could
// drift apart with no one the wiser.
//
// Only from the moment the ledger began naming who took the money. Everything
// before that is the backfill, which was built from `orders` and could not know
// an actor; that history is not recoverable and is not this check's business.
const { data: staffPaid, error: sErr } = await all(() => db
  .from("payments")
  .select("actor_email, method, amount, created_at")
  .not("actor_email", "is", null)
  .order("created_at"));
if (sErr) { console.log(`  cannot read payments: ${sErr.message}`); process.exit(1); }

const era = staffPaid[0]?.created_at;

if (!era) {
  console.log("    –        no staff-taken payment yet — nothing to reconcile");
} else {
  const { data: logs, error: lErr } = await all(() => db
    .from("user_logs")
    .select("actor_email, detail, created_at")
    // A customer account collected in person is money in a drawer too.
    .in("entity", ["bill", "account"])
    // Both, because a bill settled in parts writes one line per collection:
    // `collected` while something is still owed, `paid` for the one that
    // closes it. Counting only the last would say the waiter's drawer holds
    // one payment where it holds four.
    .in("action", ["paid", "collected"])
    .gte("created_at", era));
  if (lErr) { console.log(`  cannot read user_logs: ${lErr.message}`); process.exit(1); }

  // 5. Cash is handed to a person, so the ledger must name them.
  const anonCash = staffPaid.filter(p => p.method === "cash" && !p.actor_email);
  const { data: allSince } = await all(() => db
    .from("payments")
    .select("method, actor_email")
    .eq("method", "cash")
    .gte("created_at", era));
  const nameless = (allSince ?? []).filter(p => !p.actor_email);
  nameless.length === 0 && anonCash.length === 0
    ? ok("every cash payment says who took it")
    : bad(`${nameless.length} cash payment(s) since the ledger began with nobody named`);

  // 6. Per person and method, the drawer and the ledger say the same number.
  const key = (actor, method) => `${actor} · ${method}`;
  const ledger = new Map();
  for (const p of staffPaid) {
    const k = key(p.actor_email, p.method);
    ledger.set(k, (ledger.get(k) ?? 0) + Number(p.amount));
  }

  const drawer = new Map();
  for (const row of logs ?? []) {
    const fields = {};
    for (const part of (row.detail ?? "").split(" ")) {
      const at = part.indexOf("=");
      if (at > 0) fields[part.slice(0, at)] = part.slice(at + 1);
    }
    const amount = Number(fields.amount);
    if (!Number.isFinite(amount) || !fields.method) continue;
    const k = key(row.actor_email, fields.method);
    drawer.set(k, (drawer.get(k) ?? 0) + amount);
  }

  const drifted = [...new Set([...ledger.keys(), ...drawer.keys()])]
    .map(k => ({ k, l: ledger.get(k) ?? 0, d: drawer.get(k) ?? 0 }))
    .filter(({ l, d }) => Math.abs(l - d) > CENT);

  drifted.length === 0
    ? ok(`the drawer and the ledger agree (${ledger.size} person/method total(s))`)
    : bad(
        `${drifted.length} disagree between the corte and the ledger: ` +
          drifted.slice(0, 3).map(({ k, l, d }) => `${k} — ledger ${l.toFixed(2)}, log ${d.toFixed(2)}`).join("; "),
      );
}

// ── Every sale handed back is written down ─────────────────────────────────
//
// A cancelled sale keeps its payment — the money really did arrive — and the
// handback is a line in the activity log naming who TOOK it, which is what the
// corte subtracts from that person's drawer. Before those lines carried an
// amount, a cash sale cancelled and handed back left the corte expecting the
// cash, and an honest waiter read as short by exactly that much. The ledger and
// the collection log both still said +100, so the drawer check above agreed
// with itself and could not see it.
//
// So: a paid order cancelled from REFUND_ERA on must have refund lines that add
// up to its payments. Cancels before it were logged without an amount and
// cannot be reconciled after the fact; like the drawer's era, that history is
// left alone rather than guessed at.
const REFUND_ERA = "2026-09-22T00:00:00Z";
{
  const { data: cancelLogs, error: gErr } = await all(() => db
    .from("user_logs").select("restaurant_id, action, detail")
    .eq("entity", "order").in("action", ["refunded", "cancelled"]).gte("created_at", REFUND_ERA));

  if (gErr) {
    bad(`cannot read the cancel log: ${gErr.message}`);
  } else {
    const unwritten = [];
    const disagreeing = [];
    let checked = 0;
    for (const o of orders.filter(o => o.status === "cancelled" && o.paid && !attribution.cancelled.has(o.id))) {
      const code = o.id.slice(0, 8);
      const mine = cancelLogs.filter(
        l => l.restaurant_id === o.restaurant_id && (l.detail ?? "").split(" ").includes(`order=${code}`),
      );
      // Cancelled before the era, or seeded straight into the table: nothing
      // after REFUND_ERA says it was cancelled, so there is nothing to hold it to.
      if (mine.length === 0) continue;
      checked++;
      const refunds = mine.filter(l => l.action === "refunded");
      const handedBack = refunds.reduce((sum, l) => {
        const m = /(?:^| )amount=([\d.]+)/.exec(l.detail ?? "");
        return sum + (m ? Number(m[1]) : 0);
      }, 0);
      // A sitting-paid order has no payment of its own; its handback is its total.
      const arrived = paidFor.get(o.id) ?? Number(o.total);
      if (refunds.length === 0) unwritten.push(`${code} (MX$${arrived.toFixed(2)})`);
      else if (Math.abs(handedBack - arrived) > CENT) {
        disagreeing.push(`${code}: paid MX$${arrived.toFixed(2)}, handed back MX$${handedBack.toFixed(2)}`);
      }
    }
    if (unwritten.length === 0 && disagreeing.length === 0) {
      ok(`every sale handed back is written down (${checked} since ${REFUND_ERA.slice(0, 10)})`);
    } else {
      if (unwritten.length) {
        bad(`${unwritten.length} paid order(s) cancelled with no handback written down: ${unwritten.slice(0, 3).join("; ")}`);
      }
      if (disagreeing.length) {
        bad(`${disagreeing.length} handback(s) that do not match what was paid: ${disagreeing.slice(0, 3).join("; ")}`);
      }
    }
  }
}

// ── Every discount given away is written down ──────────────────────────────
//
// `coupons.uses_count` is what enforces the limit, and it is incremented by
// `redeem_coupon` on every path — so a coupon can never be overspent. The
// redemption row is the other record: which order got the discount, and for
// how much. A pay-later checkout counted the use and wrote no row, because the
// deferred path returns well above the one place that logged it. The money was
// right and the paperwork was missing, which is the kind of gap nobody finds
// until an owner asks where MX$19.50 went.
{
  const { data: discounted, error: dErr } = await all(() => db
    .from("orders").select("id, coupon_code, discount").not("coupon_code", "is", null));
  const { data: redemptions, error: rErr } = await all(() => db
    .from("coupon_redemptions").select("order_id, amount"));

  if (dErr || rErr) {
    bad(`cannot read the coupon records: ${(dErr ?? rErr).message}`);
  } else {
    const byOrder = new Map((redemptions ?? []).map(r => [r.order_id, r]));
    const unwritten = [];
    const disagreeing = [];
    for (const o of discounted ?? []) {
      const row = byOrder.get(o.id);
      if (!row) unwritten.push(o);
      else if (Math.abs(Number(row.amount) - Number(o.discount)) > CENT) disagreeing.push(o);
    }
    if (unwritten.length === 0 && disagreeing.length === 0) {
      ok(`every discount given is written down (${(discounted ?? []).length} coupon order(s))`);
    } else {
      if (unwritten.length) {
        bad(`${unwritten.length} order(s) took a coupon with no redemption recorded: ` +
          unwritten.slice(0, 3).map(o => `${o.coupon_code} on ${o.id.slice(0, 8)} (MX$${o.discount})`).join("; "));
      }
      if (disagreeing.length) {
        bad(`${disagreeing.length} redemption(s) record a different amount than the order: ` +
          disagreeing.slice(0, 3).map(o => `${o.id.slice(0, 8)} (order MX$${o.discount})`).join("; "));
      }
    }
  }
}

// ── Money taken twice, waiting to be given back ──────────────────────────
// A card payment that landed on orders already settled is kept out of the
// ledger on purpose (`refunds_due`): it is the diner's, not the table's.
// Listed until the customer and our fee are both returned, and not a failure,
// because the provider may still need to answer a retry.
{
  const { data: due, error: dErr } = await db
    .from("refunds_due").select("amount, currency, table_label, created_at, refunded_at").or("refunded_at.is.null,fee_reconciled_at.is.null")
    .order("created_at", { ascending: true });
  if (dErr) bad(`cannot read refunds_due: ${dErr.message}`);
  else if (!due?.length) ok("no card payment is waiting to be refunded");
  else {
    for (const r of due) {
      console.log(`    –        ${r.refunded_at ? "fee return awaiting verification" : "refund due"}: ${Number(r.amount).toFixed(2)} ${r.currency ?? "currency unverified"} for ${r.table_label ? `table ${r.table_label}` : "a counter order"}, since ${r.created_at.slice(0, 16)}`);
    }
  }
}

await checkAccountJournal(db, all, { ok, bad });
await checkSplitSlots(db, { ok, bad });
await checkStockReturns(db, { ok, bad });
await checkDisputes(db, all, { ok, bad });
await checkDrawer(db, all, { ok, bad });
await checkPickups(db, { ok, bad });
await checkSaldo(db, all, { ok, bad });
await checkSaldoLoads(db, all, { ok, bad });
await checkSaldoSpend(db, all, { ok, bad });
await checkSaldoReturns(db, all, { ok, bad });
await checkSaldoRefunds(db, all, { ok, bad });
await checkSaldoClawbacks(db, all, { ok, bad });

console.log(
  failed === 0
    ? `\nStructural checks passed. ${payments.length} payment(s); ${attribution.exceptions} exception(s) need review.\n`
    : `\n${failed} PROBLEM(S).\n`,
);
process.exit(failed === 0 ? 0 : 1);
