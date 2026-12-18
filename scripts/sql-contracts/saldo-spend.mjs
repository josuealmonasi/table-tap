import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { actor, checkout, customer, flush, order, refused, row, sitting, value } from "./fixtures.mjs";
import { account, bonus, debit, figures, hold, key, load, login, venue } from "./saldo-fixtures.mjs";

// Saldo, PR 4 of 6: paying with the balance. A quote freezes the sale and
// holds the balance; settling writes the payments, their allocations, the
// debit and the paid orders in one transaction. Every case ends under
// zz_check_paid_coverage and saldo_check_payment_link (flush), so an order
// covered twice, or a payment without its one debit, fails the case. The
// harness has one connection: a race is written as the two orders it can
// commit in under lock_restaurant_money.

/** A venue with a cashier and a card holding `cents`. */
async function wallet(db, cents, { role = "cashier" } = {}) {
  const { id: tenant, owner } = await venue(db);
  const card = await account(db, tenant);
  await load(db, tenant, card.id, cents);
  return { tenant, owner, card, staff: await login(db, tenant, role) };
}

const quoteBill = (db, f, orders, { table = null, tip = 0, ceiling = null, clientKey = key(), digest = f.card.digest,
  user = f.staff, tenant = f.tenant } = {}) =>
  value(db, "select saldo_quote_bill_v1($1, $2, $3, $4, $5, $6, $7::uuid[], $8, $9, $10) as value",
    [tenant, f.card.id, digest, user, actor, table, orders, tip, ceiling, clientKey]);

const settle = (db, f, quote, method = null, { shift = null, terminal = null, user = f.staff } = {}) =>
  value(db, "select saldo_settle_quote_v1($1, $2, $3, $4, $5, $6, $7, null) as value",
    [f.tenant, quote.quote_id, user, actor, method, terminal, shift]);

const cancelQuote = (db, f, quote) =>
  value(db, "select saldo_cancel_quote_v1($1, $2, $3) as value", [f.tenant, quote.quote_id, f.staff]);

const payBill = (db, f, table, orders, ceiling, { clientKey = key(), digest = f.card.digest, tenant = f.tenant } = {}) =>
  value(db, "select saldo_pay_bill_v1($1, $2, $3, $4, $5::uuid[], $6, $7) as value",
    [tenant, f.card.id, digest, table, orders, ceiling, clientKey]);

const quoteTill = (db, f, ref, total, { tip = 0, ceiling = null, clientKey = key(), user = f.staff } = {}) =>
  value(db, "select saldo_quote_till_v1($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) as value",
    [f.tenant, f.card.id, f.card.digest, user, actor, ref, total, tip, ceiling, clientKey]);

const ring = (db, f, ref, quote, { total, tip = 0, method = null, demand = [], inventory = false, shift = null,
  revision = "initial", user = f.staff } = {}) =>
  value(db, "select ring_pos_saldo_sale_v1($1, $2, $3, $4, $5, $6, 'received', $7, null, $8, $9, 5, $10, $11) as value",
    [f.tenant, ref, { subtotal: total - tip, service_fee: 0, tip, discount: 0, total, tax_pct: 0, promo_detail: [],
      currency: "MXN", items: [] }, quote.quote_id, user, actor, method, JSON.stringify(demand), inventory, shift, revision]);

/** What covers one order: each tender's share and tip, in centavos. */
const coverage = async (db, sale) => (await db.query(`select p.method, (a.amount * 100)::int as cents, (a.tip * 100)::int as tip
  from payment_allocations a join payments p on p.id = a.payment_id where a.order_id = $1 order by p.method desc`, [sale])).rows;
const sale = (db, id) => row(db, "select paid, pay_method, (total * 100)::int as cents from orders where id = $1", [id]);
const count = (db, sql, args) => value(db, `select count(*)::int as value from ${sql}`, args);
const spends = (db, f) => count(db, "saldo_entries where account_id = $1 and kind = 'spend'", [f.card.id]);
/** Fifteen minutes later: a hold is immutable, so only its guard's owner can age it. */
async function expireHold(db, quote) {
  await flush(db);
  for (const [table, guard, where] of [["saldo_holds", "saldo_guard_state", "id = (select hold_id from saldo_quotes where id = $1)"],
    ["saldo_quotes", "saldo_guard_quote", "id = $1"]]) {
    await db.query(`alter table ${table} disable trigger ${guard}`);
    await db.query(`update ${table} set expires_at = now() - interval '1 minute' where ${where}`, [quote.quote_id]);
    await db.query(`alter table ${table} enable trigger ${guard}`);
  }
}

export const saldoSpendCases = [
  ["saldo_till_sale_paid_whole_writes_one_payment_and_one_debit", async db => {
    const f = await wallet(db, 30000);
    await bonus(db, f.tenant, f.card.id, 5000);
    await db.query("insert into loyalty_programs (restaurant_id, active, goal, reward) values ($1, true, 5, 'Coffee')", [f.tenant]);
    const menu = await value(db, "insert into menus (restaurant_id, name, active) values ($1, 'Contract', true) returning id as value", [f.tenant]);
    const item = await value(db, `insert into menu_items (restaurant_id, menu_id, name, price, stock)
      values ($1, $2, 'Taco', 60, 5) returning id as value`, [f.tenant, menu]);
    const revision = await value(db, `select coalesce((select revision::text from order_catalog_revisions
      where restaurant_id = $1), 'initial') as value`, [f.tenant]);
    const ref = randomUUID();
    const quote = await quoteTill(db, f, ref, 12000);
    assert.deepEqual([quote.saldo_cents, quote.rest_cents, quote.status], [12000, 0, "open"]);
    assert.equal((await figures(db, f.tenant, f.card.id)).available, 23000, "the quote holds its part");
    const sell = () => ring(db, f, ref, quote, { total: 120, demand: [{ item_id: item, qty: 2 }], inventory: true, revision });
    const sold = await sell();
    await flush(db);
    assert.equal(sold.outcome, "settled");
    assert.equal(sold.saldo.remaining_cents, 23000);
    assert.deepEqual(await sale(db, ref), { paid: true, pay_method: "saldo", cents: 12000 });
    assert.deepEqual(await coverage(db, ref), [{ method: "saldo", cents: 12000, tip: 0 }]);
    const books = await figures(db, f.tenant, f.card.id);
    assert.deepEqual([books.posted, books.bonus, books.held, books.available], [23000, 0, 0, 23000], "bonus is spent first");
    // A lost answer rings again: one sale, one debit, one lot of stock, one stamp.
    const again = await sell();
    await flush(db);
    assert.equal(again.outcome, "settled");
    assert.equal(again.saldo.quote_id, quote.quote_id);
    assert.equal(await spends(db, f), 1);
    assert.equal(await count(db, "payments where restaurant_id = $1", [f.tenant]), 1);
    assert.equal(await value(db, "select stock as value from menu_items where id = $1", [item]), 3, "stock moved twice");
    assert.equal(await value(db, "select loyalty_progress($1) as value", [f.card.card]), 1, "the paying card earns one visit");
    // The same reference rung with another tender is not this sale.
    assert.equal((await ring(db, f, ref, quote, { total: 120, method: "cash", revision })).outcome, "conflict");
    await refused(db, "saldo_refused:pos_ref", () => quoteTill(db, f, ref, 1000));
  }],
  ["saldo_till_mixed_tender_covers_the_sale_exactly", async db => {
    const f = await wallet(db, 5000);
    const shift = await value(db, "insert into cash_shifts (restaurant_id, opened_by, opening_amount) values ($1, $2, 100) returning id as value",
      [f.tenant, actor]);
    const ref = randomUUID();
    const quote = await quoteTill(db, f, ref, 11000, { tip: 1000 });
    assert.deepEqual([quote.saldo_cents, quote.rest_cents, quote.tip_cents], [5000, 6000, 1000]);
    // The rest is owed: no tender is not an answer, and an online card is not one.
    await refused(db, "saldo_refused:rest_tender", () => ring(db, f, ref, quote, { total: 110, tip: 10 }));
    await refused(db, "saldo_refused:quote_stale", () => ring(db, f, ref, quote, { total: 111, tip: 10, method: "cash" }));
    const sold = await ring(db, f, ref, quote, { total: 110, tip: 10, method: "cash", shift });
    await flush(db);
    assert.equal(sold.outcome, "settled");
    assert.deepEqual(await coverage(db, ref), [{ method: "saldo", cents: 5000, tip: 0 }, { method: "cash", cents: 6000, tip: 1000 }]);
    assert.equal((await sale(db, ref)).pay_method, null, "two tenders have no single name");
    const totals = await value(db, "select cash_shift_totals($1, $2, clock_timestamp()) as value", [f.tenant, shift]);
    assert.deepEqual([Number(totals.saldoLoads), Number(totals.expected)], [0, 160], "the drawer holds only the cash part");
  }],
  ["saldo_table_bill_over_two_sittings_is_covered_and_leaves_the_drawer_alone", async db => {
    const f = await wallet(db, 15000, { role: "waiter" });
    const shift = await value(db, "insert into cash_shifts (restaurant_id, opened_by, opening_amount) values ($1, $2, 100) returning id as value",
      [f.tenant, actor]);
    const place = await sitting(db, f.tenant);
    const first = await order(db, f.tenant, { ...place, created: "2026-01-01T10:00:00Z" });
    await db.query("update table_sessions set closed_at = now() where id = $1", [place.session]);
    const later = await value(db, "insert into table_sessions (restaurant_id, table_id) values ($1, $2) returning id as value", [f.tenant, place.table]);
    const second = await order(db, f.tenant, { table: place.table, session: later, total: 110, tip: 10, created: "2026-01-01T11:00:00Z" });
    const quote = await quoteBill(db, f, [second, first], { table: place.table, tip: 500 });
    assert.deepEqual([quote.total_cents, quote.saldo_cents, quote.rest_cents, quote.tip_cents], [21500, 15000, 6500, 1500]);
    const paid = await settle(db, f, quote, "card", { terminal: "AB-1" });
    await flush(db);
    assert.deepEqual(paid.order_ids, [first, second]);
    assert.deepEqual(await coverage(db, first), [{ method: "saldo", cents: 10000, tip: 0 }, { method: "card", cents: 500, tip: 500 }]);
    assert.deepEqual(await coverage(db, second), [{ method: "saldo", cents: 5000, tip: 0 }, { method: "card", cents: 6000, tip: 1000 }]);
    assert.equal(await spends(db, f), 2, "one debit for each sitting's payment");
    const totals = await value(db, "select cash_shift_totals($1, $2, clock_timestamp()) as value", [f.tenant, shift]);
    assert.equal(Number(totals.expected), 100);
    // A replay answers; another tender under the same quote is not the same collection.
    assert.equal((await settle(db, f, quote, "card", { terminal: "AB-1" })).replayed, true);
    await refused(db, "saldo_refused:key_reused", () => settle(db, f, quote, "cash"));
    assert.equal(await spends(db, f), 2);
    await refused(db, "saldo_refused:quote_settled", () => cancelQuote(db, f, quote));
  }],
  ["saldo_quote_key_replays_or_refuses", async db => {
    const f = await wallet(db, 20000);
    const id = await order(db, f.tenant);
    const clientKey = key();
    const quote = await quoteBill(db, f, [id], { clientKey });
    const again = await quoteBill(db, f, [id], { clientKey });
    assert.deepEqual(again, { ...quote, replayed: true });
    await refused(db, "saldo_refused:key_reused", () => quoteBill(db, f, [id], { clientKey, ceiling: 1 }));
    assert.equal(await count(db, "saldo_holds where account_id = $1 and status = 'active'", [f.card.id]), 1);
    // Asking again replaces the older quote of the same bill instead of holding twice.
    const newer = await quoteBill(db, f, [id], { ceiling: 4000 });
    assert.equal(newer.saldo_cents, 4000);
    assert.equal((await figures(db, f.tenant, f.card.id)).held, 4000);
    await refused(db, "saldo_refused:quote_cancelled", () => settle(db, f, quote));
    assert.equal((await cancelQuote(db, f, newer)).status, "cancelled");
    assert.equal((await cancelQuote(db, f, newer)).status, "cancelled");
    assert.equal((await figures(db, f.tenant, f.card.id)).available, 20000);
  }],
  ["saldo_stale_quote_writes_nothing", async db => {
    const f = await wallet(db, 20000);
    const id = await order(db, f.tenant);
    const quote = await quoteBill(db, f, [id]);
    await db.query("update orders set subtotal = 90, total = 90 where id = $1", [id]);
    await refused(db, "saldo_refused:quote_stale", () => settle(db, f, quote));
    const other = await order(db, f.tenant);
    const paidElsewhere = await quoteBill(db, f, [other]);
    await db.query("select set_config('tabletap.allocation_writer', 'v1', true)");
    await db.query(`insert into payments (restaurant_id, order_id, amount, method, actor_email) values ($1, $2, 100, 'cash', $3)`,
      [f.tenant, other, actor]);
    await db.query("update orders set paid = true where id = $1", [other]);
    await flush(db);
    await refused(db, "saldo_refused:order", () => settle(db, f, paidElsewhere));
    assert.equal(await spends(db, f), 0);
    assert.deepEqual(await coverage(db, other), [{ method: "cash", cents: 10000, tip: 0 }]);
  }],
  ["saldo_late_collection_needs_the_balance_still_there", async db => {
    // The terminal charged the rest, and the hold lapsed meanwhile.
    const f = await wallet(db, 10000);
    const id = await order(db, f.tenant, { total: 150 });
    const quote = await quoteBill(db, f, [id]);
    await expireHold(db, quote);
    const late = await settle(db, f, quote, "card");
    await flush(db);
    assert.equal(late.outcome, "settled", "the balance is still there, so the late collection settles once");
    assert.deepEqual(await coverage(db, id), [{ method: "saldo", cents: 10000, tip: 0 }, { method: "card", cents: 5000, tip: 0 }]);

    const g = await wallet(db, 10000);
    const owed = await order(db, g.tenant, { total: 150 });
    const gone = await quoteBill(db, g, [owed]);
    await expireHold(db, gone);
    await debit(db, g.tenant, g.card.id, g.card.digest, 4000);
    await refused(db, "saldo_refused:hold_expired", () => settle(db, g, gone, "card"));
    assert.equal((await sale(db, owed)).paid, false, "nothing was written: the bill is still owed whole");
    assert.deepEqual(await coverage(db, owed), []);
    assert.equal((await figures(db, g.tenant, g.card.id)).posted, 6000);
    // What the terminal took is recorded as an ordinary part of that bill.
    await db.query("select set_config('tabletap.allocation_writer', 'v1', true)");
    await db.query("insert into payments (restaurant_id, order_id, amount, method, actor_email) values ($1, $2, 50, 'card', $3)",
      [g.tenant, owed, actor]);
    await flush(db);
    const rest = await quoteBill(db, g, [owed]);
    assert.deepEqual([rest.total_cents, rest.saldo_cents, rest.rest_cents], [10000, 6000, 4000]);
  }],
  ["saldo_quoted_bill_opens_no_card_page", async db => {
    const f = await wallet(db, 10000);
    const place = await sitting(db, f.tenant);
    const id = await order(db, f.tenant, { ...place, total: 150 });
    const other = await order(db, f.tenant);
    const quote = await quoteBill(db, f, [id], { table: place.table });
    await refused(db, "checkout_scope_busy", () => checkout(db, f.tenant, id));
    await checkout(db, f.tenant, other);
    // A part of the divided bill names its split, not these orders.
    const split = await value(db, `insert into bill_splits (restaurant_id, session_id, shares, proposed_by, status, amount)
      values ($1, $2, 2, 'diner-first', 'proposed', 0) returning id as value`, [f.tenant, place.session]);
    const part = `insert into diner_checkouts (id, restaurant_id, stripe_account_id, livemode, currency, amount_cents,
      metadata, order_ids, idempotency_key, stripe_params)
      values ($1, $2, 'acct_contract', false, 'MXN', 5000, $3, '{}', $4, '{}')`;
    await refused(db, "checkout_scope_busy", () => db.query(part, [randomUUID(), f.tenant, { split_id: split }, key()]));
    // Given back, or past its fifteen minutes, the quote blocks nothing.
    await cancelQuote(db, f, quote);
    await checkout(db, f.tenant, id);
    const g = await wallet(db, 10000);
    const late = await order(db, g.tenant);
    await expireHold(db, await quoteBill(db, g, [late]));
    await checkout(db, g.tenant, late);
  }],
  ["saldo_collection_replay_refuses_another_voucher", async db => {
    const f = await wallet(db, 10000);
    const id = await order(db, f.tenant, { total: 150 });
    const quote = await quoteBill(db, f, [id]);
    await settle(db, f, quote, "card", { terminal: "A-1" });
    assert.equal((await settle(db, f, quote, "card", { terminal: "A-1" })).replayed, true);
    assert.equal((await settle(db, f, quote, "card")).replayed, true, "a retry without the voucher is the same charge");
    await refused(db, "saldo_refused:key_reused", () => settle(db, f, quote, "card", { terminal: "B-2" }));
    assert.equal(await spends(db, f), 1);
    // A first charge saved without its voucher says nothing about this one.
    const bare = await wallet(db, 10000);
    const blind = await quoteBill(db, bare, [await order(db, bare.tenant, { total: 150 })]);
    await settle(db, bare, blind, "card");
    await refused(db, "saldo_refused:key_reused", () => settle(db, bare, blind, "card", { terminal: "B-2" }));
    assert.equal((await settle(db, bare, blind, "card")).replayed, true);
  }],
  ["saldo_quote_ends_after_two_hours", async db => {
    const f = await wallet(db, 10000);
    const id = await order(db, f.tenant);
    const quote = await quoteBill(db, f, [id]);
    await flush(db);
    await db.query("alter table saldo_quotes disable trigger saldo_guard_quote");
    await db.query("update saldo_quotes set created_at = now() - interval '121 minutes' where id = $1", [quote.quote_id]);
    await db.query("alter table saldo_quotes enable trigger saldo_guard_quote");
    await refused(db, "saldo_refused:quote_expired", () => settle(db, f, quote));
    assert.equal((await cancelQuote(db, f, quote)).status, "cancelled");
  }],
  ["saldo_two_sales_cannot_spend_the_same_balance", async db => {
    const f = await wallet(db, 10000);
    const [one, two] = [await order(db, f.tenant, { total: 80 }), await order(db, f.tenant, { total: 80 })];
    const first = await quoteBill(db, f, [one]);
    const second = await quoteBill(db, f, [two]);
    assert.deepEqual([first.saldo_cents, second.saldo_cents], [8000, 2000], "the second gets only what is left");
    await refused(db, "saldo_refused:insufficient", () => debit(db, f.tenant, f.card.id, f.card.digest, 1));
    await settle(db, f, second, "cash");
    await settle(db, f, first);
    await flush(db);
    const books = await figures(db, f.tenant, f.card.id);
    assert.deepEqual([books.posted, books.available], [0, 0]);
    const three = await order(db, f.tenant);
    await refused(db, "saldo_refused:insufficient", () => quoteBill(db, f, [three]));
  }],
  ["saldo_spend_needs_an_active_account_and_the_current_code", async db => {
    const f = await wallet(db, 20000);
    const id = await order(db, f.tenant);
    await refused(db, "saldo_refused:credential", () => quoteBill(db, f, [id], { digest: "f".repeat(64) }));
    const quote = await quoteBill(db, f, [id]);
    await db.query("savepoint reissued");
    await db.query("update loyalty_cards set code = $2 where id = $1", [f.card.card, randomUUID().replaceAll("-", "").toUpperCase()]);
    await refused(db, "saldo_refused:credential", () => settle(db, f, quote));
    await db.query("rollback to savepoint reissued");
    await db.query("select saldo_freeze_v1($1, $2, $3, 'Customer reported the card lost', $4)", [f.tenant, f.card.id, f.owner, key()]);
    await refused(db, "saldo_refused:frozen", () => settle(db, f, quote));
    await refused(db, "saldo_refused:frozen", () => quoteBill(db, f, [id]));
    await refused(db, "saldo_refused:frozen", () => quoteTill(db, f, randomUUID(), 1000));
    const place = await sitting(db, f.tenant);
    const dinner = await order(db, f.tenant, place);
    await refused(db, "saldo_refused:frozen", () => payBill(db, f, place.table, [dinner], 10000));
    assert.equal(await spends(db, f), 0);
  }],
  ["saldo_spend_stays_inside_its_restaurant_and_role", async db => {
    const f = await wallet(db, 20000);
    const g = await wallet(db, 20000);
    const id = await order(db, f.tenant);
    const foreign = await order(db, g.tenant);
    await refused(db, "saldo_refused:order", () => quoteBill(db, f, [foreign]));
    await refused(db, "saldo_refused:account", () => quoteBill(db, g, [id], { tenant: f.tenant, user: f.staff }));
    await refused(db, "saldo_refused:role", () => quoteBill(db, f, [id], { user: g.staff }));
    const quote = await quoteBill(db, f, [id]);
    await refused(db, "saldo_refused:quote", () => settle(db, g, quote));
    const waiter = await login(db, f.tenant, "waiter");
    const kitchen = await login(db, f.tenant, "kitchen");
    await refused(db, "saldo_refused:role", () => quoteTill(db, f, randomUUID(), 1000, { user: waiter }));
    await refused(db, "saldo_refused:role", () => settle(db, f, quote, null, { user: kitchen }));
    assert.equal((await settle(db, f, quote, null, { user: waiter })).outcome, "settled");
  }],
  ["saldo_spends_while_switched_off_or_downgraded", async db => {
    const f = await wallet(db, 20000);
    await db.query("select saldo_configure_v1($1, $2, false, null, $3)", [f.tenant, f.owner, key()]);
    assert.equal(await value(db, "select saldo_available_v1($1) as value", [f.tenant]), false);
    const id = await order(db, f.tenant);
    assert.equal((await settle(db, f, await quoteBill(db, f, [id]))).outcome, "settled");
    await db.query("update restaurants set plan = 'caja' where id = $1", [f.tenant]);
    const ref = randomUUID();
    const sold = await ring(db, f, ref, await quoteTill(db, f, ref, 10000), { total: 100 });
    assert.equal(sold.outcome, "settled");
    assert.equal((await figures(db, f.tenant, f.card.id)).posted, 0);
  }],
  ["saldo_refuses_what_it_does_not_pay", async db => {
    const f = await wallet(db, 50000);
    const pickup = await value(db, `insert into orders (restaurant_id, subtotal, total, status, fulfilment)
      values ($1, 100, 100, 'pending_payment', 'pickup') returning id as value`, [f.tenant]);
    await refused(db, "saldo_refused:pickup", () => quoteBill(db, f, [pickup]));
    const tab = await customer(db, f.tenant);
    const onAccount = randomUUID();
    const charged = await value(db, `select ring_pos_account_v5($1, $2, $3, $4, $5, 'received', '[]'::jsonb, false, 5, 'initial') as value`,
      [f.tenant, onAccount, { subtotal: 100, service_fee: 0, tip: 0, discount: 0, total: 100, tax_pct: 0, promo_detail: [],
        currency: "MXN", items: [] }, tab, actor]);
    assert.equal(charged.outcome, "settled");
    await refused(db, "saldo_refused:on_account", () => quoteBill(db, f, [onAccount]));
    const dollars = await order(db, f.tenant);
    await db.query("update orders set currency = 'USD' where id = $1", [dollars]);
    await refused(db, "saldo_refused:currency", () => quoteBill(db, f, [dollars]));
    const charging = await order(db, f.tenant);
    await checkout(db, f.tenant, charging);
    await refused(db, "saldo_refused:paying", () => quoteBill(db, f, [charging]));
    const place = await sitting(db, f.tenant);
    const divided = await order(db, f.tenant, place);
    await db.query(`insert into bill_splits (restaurant_id, session_id, shares, proposed_by, status, amount)
      values ($1, $2, 2, 'diner-first', 'proposed', 0)`, [f.tenant, place.session]);
    await refused(db, "saldo_refused:split", () => payBill(db, f, place.table, [divided], 10000));
    const tipped = await order(db, f.tenant, { total: 110, tip: 10 });
    const quote = await quoteBill(db, f, [tipped]);
    await refused(db, "saldo_refused:tip_tender", () => settle(db, f, quote));
    assert.equal(await spends(db, f), 0);
  }],
  ["saldo_diner_pays_whole_orders_once", async db => {
    const f = await wallet(db, 12000);
    const place = await sitting(db, f.tenant);
    const [one, two] = [await order(db, f.tenant, place), await order(db, f.tenant, { ...place, total: 50 })];
    await refused(db, "saldo_refused:quote_stale", () => payBill(db, f, place.table, [one], 9999));
    await refused(db, "saldo_refused:online_mixed", () => payBill(db, f, place.table, [one, two], 15000));
    await refused(db, "saldo_refused:order", () => payBill(db, f, null, [one], 10000));
    const clientKey = key();
    const paid = await payBill(db, f, place.table, [one], 10000, { clientKey });
    await flush(db);
    assert.deepEqual([paid.saldo_cents, paid.remaining_cents, paid.replayed], [10000, 2000, false]);
    assert.equal((await payBill(db, f, place.table, [one], 10000, { clientKey })).replayed, true);
    await refused(db, "saldo_refused:key_reused", () => payBill(db, f, place.table, [two], 10000, { clientKey }));
    await refused(db, "saldo_refused:order", () => payBill(db, f, place.table, [one], 10000));
    assert.equal(await spends(db, f), 1);
    assert.equal((await sale(db, two)).paid, false);
    assert.equal(await value(db, "select actor_email as value from payments where restaurant_id = $1 and method = 'saldo'", [f.tenant]), null);
    // Paying with what is left is never a way around the remaining figure.
    await hold(db, f.tenant, f.card.id, f.card.digest, 2000);
    await refused(db, "saldo_refused:insufficient", () => payBill(db, f, place.table, [two], 10000));
  }],
  ["saldo_sale_refund_is_refused_by_name_until_pr_5", async db => {
    const f = await wallet(db, 4000);
    const id = await order(db, f.tenant);
    await settle(db, f, await quoteBill(db, f, [id]), "cash");
    await flush(db);
    await refused(db, "saldo_refused:refund_deferred", () => db.query(
      "select prepare_order_refund($1, $2, $3, '[]', true, null, null, null)", [f.tenant, id, actor]));
    assert.equal((await sale(db, id)).paid, true);
    assert.equal(await count(db, "refund_operations where restaurant_id = $1", [f.tenant]), 0);
  }],
  ["saldo_payment_and_debit_exist_only_together", async db => {
    const f = await wallet(db, 20000);
    const id = await order(db, f.tenant);
    await db.query("select set_config('tabletap.allocation_writer', 'v1', true)");
    await refused(db, "a saldo payment and its debit do not match", () => db.query(
      "insert into payments (restaurant_id, order_id, amount, method) values ($1, $2, 100, 'saldo')", [f.tenant, id]));
    await refused(db, "a saldo payment and its debit do not match", () => value(db,
      "select saldo_debit_v1($1, $2, $3, 1000, null, 'payment', $4, $5, $6) as value",
      [f.tenant, f.card.id, f.card.digest, randomUUID(), actor, key()]));
    await db.query("savepoint shape");
    await assert.rejects(db.query("insert into payments (restaurant_id, order_id, amount, tip, method) values ($1, $2, 100, 10, 'saldo')",
      [f.tenant, id]), { code: "23514" }, "a tip is never paid with saldo");
    await db.query("rollback to savepoint shape");
    const quote = await quoteBill(db, f, [id]);
    await settle(db, f, quote);
    await flush(db);
    await refused(db, "a settled saldo quote is immutable", () =>
      db.query("update saldo_quotes set saldo_cents = 1 where id = $1", [quote.quote_id]));
    await refused(db, "saldo rows are never deleted", () => db.query("delete from saldo_quotes where id = $1", [quote.quote_id]));
  }],
];
