import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { actor, code, refused, restaurant, value } from "./fixtures.mjs";
import { account, debit, figures, key, load, login, post, reserve, venue } from "./saldo-fixtures.mjs";

// Saldo, PR 3 of 6 (schema.sql, "Saldo, PR 3 of 6"): loading saldo online and
// at the till. An online load credits once, only when every fact Stripe
// reports matches the saved attempt; an expired one returns its headroom; a
// capture that cannot be credited becomes one refund obligation. A till load
// writes its evidence and its credit together: cash into the open MXN shift,
// a terminal voucher used once.

const count = (db, sql, args) => value(db, `select count(*)::int as value from ${sql}`, args);
const stripeAccount = (db, tenant) => value(db, "select stripe_account_id as value from restaurants where id = $1", [tenant]);

/** Open an online load and bind its session, as POST /api/saldo/load does. */
export async function online(db, tenant, a, cents, { clientKey = key() } = {}) {
  const funding = randomUUID();
  const params = { mode: "payment", metadata: { saldo_funding: funding, restaurant_id: tenant } };
  const opened = await value(db, `select saldo_open_online_load_v1($1, $2, $3, $4, $5, false, $6,
      now() + interval '2 hours', $7) as value`, [tenant, funding, a.id, a.digest, cents, params, clientKey]);
  const session = `cs_test_${code()}`;
  await value(db, "select saldo_bind_online_load_v1($1, $2, $3) as value", [tenant, opened.funding_id, session]);
  return { ...opened, session, account: await stripeAccount(db, tenant) };
}

/** What the Connect webhook passes once Stripe says the session is paid. */
export function credit(db, tenant, load, overrides = {}) {
  const facts = { session: load.session, account: load.account, livemode: false, currency: "mxn",
    amount: load.amount_cents, intent: "pi_test_saldo1", ...overrides };
  return value(db, "select saldo_credit_online_load_v1($1, $2, $3, $4, $5, $6, $7, $8) as value",
    [tenant, load.funding_id, facts.session, facts.account, facts.livemode, facts.currency, facts.amount, facts.intent]);
}

export function till(db, tenant, a, cents, { rail = "cash", cashier, ref = null, digest = a.digest, clientKey = key() }) {
  return value(db, "select saldo_till_load_v1($1, $2, $3, $4, $5, $6, $7, $8) as value",
    [tenant, a.id, digest, cents, rail, cashier, ref, clientKey]);
}

export const openShift = (db, tenant) => value(db, `insert into cash_shifts (restaurant_id, opened_by, opening_amount)
  values ($1, $2, 100) returning id as value`, [tenant, actor]);

/** A reservation made earlier that has since expired: it no longer holds its room. */
const expiredReservation = (db, tenant, accountId, cents, { channel = "online", cashier = null } = {}) => value(db,
  `insert into saldo_load_reservations (restaurant_id, account_id, amount_cents, channel, cashier_id, expires_at,
     created_at, client_key, request_hash)
   values ($1, $2, $3, $4, $5, now() - interval '1 minute', now() - interval '1 hour', $6, 'contract')
   returning id as value`, [tenant, accountId, cents, channel, cashier, key()]);

/** A capture that arrived after its reservation expired: one refund obligation, due. */
export async function owedLoad(db, tenant, a, cents) {
  const late = await online(db, tenant, a, cents);
  await value(db, "select saldo_expire_online_load_v1($1, $2, $3, $4, false, 'expired') as value",
    [tenant, late.funding_id, late.session, late.account]);
  const owed = await credit(db, tenant, late);
  assert.equal(owed.status, "refund_due");
  return { ...late, obligation: owed.obligation_id };
}

/** Run one statement as the server's own role (service_role), as the recovery job does. */
async function asService(db, sql, args, { denied = false } = {}) {
  await db.query("savepoint service");
  try {
    await db.query("set local role service_role");
    if (denied) return await assert.rejects(db.query(sql, args), { code: "42501" });
    const result = await db.query(sql, args);
    await db.query("reset role");
    await db.query("release savepoint service");
    return result;
  } finally {
    if (denied) await db.query("rollback to savepoint service");
  }
}

export const saldoLoadCases = [
  ["saldo_online_load_credits_once_on_replay", async db => {
    const { id: tenant } = await venue(db);
    const a = await account(db, tenant);
    const load = await online(db, tenant, a, 50000);
    assert.equal((await figures(db, tenant, a.id)).pending, 50000, "the attempt reserves its headroom");
    const first = await credit(db, tenant, load);
    assert.deepEqual([first.status, first.folio, first.replayed], ["credited", 1, false]);
    const again = await credit(db, tenant, load);
    assert.deepEqual([again.status, again.entry_id, again.replayed], ["credited", first.entry_id, true], "a duplicate delivery is a no-op");
    await refused(db, "saldo_refused:funding_mismatch", () => credit(db, tenant, load, { intent: "pi_test_other" }));
    assert.equal(await count(db, "saldo_entries where account_id = $1 and kind = 'load'", [a.id]), 1);
    assert.equal(await count(db, "saldo_entries where source_type = 'saldo_funding' and source_ref = $1", [load.funding_id]), 1);
    assert.deepEqual(await figures(db, tenant, a.id), { posted: 50000, paid: 50000, bonus: 0, held: 0, pending: 0, available: 50000 });
    await refused(db, "saldo_refused:funding_mismatch", () =>
      db.query("select saldo_bind_online_load_v1($1, $2, $3)", [tenant, load.funding_id, `cs_test_${code()}`]));
    const opener = (await db.query("select client_key from saldo_fundings where id = $1", [load.funding_id])).rows[0].client_key;
    const replay = await value(db, `select saldo_open_online_load_v1($1, $2, $3, $4, 50000, false, '{}', now() + interval '1 hour', $5) as value`,
      [tenant, randomUUID(), a.id, a.digest, opener]);
    assert.deepEqual([replay.funding_id, replay.replayed], [load.funding_id, true], "the same key answers the first attempt");
  }],
  ["saldo_online_mismatched_facts_are_refused", async db => {
    const { id: tenant } = await venue(db);
    const a = await account(db, tenant);
    const load = await online(db, tenant, a, 20000);
    for (const wrong of [{ amount: 20001 }, { currency: "usd" }, { account: `acct_${code()}` }, { livemode: true },
      { session: `cs_test_${code()}` }, { intent: null }, { intent: "ch_not_an_intent" }]) {
      await refused(db, "saldo_refused:funding_mismatch", () => credit(db, tenant, load, wrong));
    }
    assert.equal(await count(db, "saldo_entries where account_id = $1", [a.id]), 0, "nothing was credited");
    assert.equal(await value(db, "select status as value from saldo_fundings where id = $1", [load.funding_id]), "pending");
    const other = await restaurant(db);
    await refused(db, "saldo_refused:funding", () => credit(db, other.id, load));
    await refused(db, "saldo_refused:funding", () =>
      db.query("select saldo_bind_online_load_v1($1, $2, $3)", [other.id, load.funding_id, load.session]));
  }],
  ["saldo_online_expired_session_cancels_reservation", async db => {
    const { id: tenant } = await venue(db);
    const a = await account(db, tenant);
    const load = await online(db, tenant, a, 30000);
    const expire = (session = load.session) => value(db,
      "select saldo_expire_online_load_v1($1, $2, $3, $4, false, 'checkout.session.expired') as value",
      [tenant, load.funding_id, session, load.account]);
    await refused(db, "saldo_refused:funding_mismatch", () => expire(null));
    const expired = await expire();
    assert.deepEqual([expired.status, expired.replayed], ["cancelled", false]);
    assert.equal(await value(db, "select status as value from saldo_load_reservations where id = $1", [load.reservation_id]), "cancelled");
    assert.equal((await figures(db, tenant, a.id)).pending, 0, "the headroom came back");
    assert.equal((await expire()).replayed, true);
    // An unbound attempt (its page never opened) is cancelled with no session.
    const funding = randomUUID();
    const unbound = await value(db, `select saldo_open_online_load_v1($1, $2, $3, $4, 1000, false, $5,
      now() + interval '1 hour', $6) as value`,
      [tenant, funding, a.id, a.digest, { metadata: { saldo_funding: funding, restaurant_id: tenant } }, key()]);
    const abandoned = await value(db, "select saldo_expire_online_load_v1($1, $2, null, $3, false, 'never opened') as value",
      [tenant, unbound.funding_id, load.account]);
    assert.equal(abandoned.status, "cancelled");
  }],
  ["saldo_uncreditable_capture_is_one_refund_obligation", async db => {
    const { id: tenant, owner } = await venue(db);
    const a = await account(db, tenant);
    const late = await online(db, tenant, a, 40000);
    await value(db, "select saldo_expire_online_load_v1($1, $2, $3, $4, false, 'expired') as value",
      [tenant, late.funding_id, late.session, late.account]);
    const owed = await credit(db, tenant, late);
    assert.deepEqual([owed.status, owed.failure_reason], ["refund_due", "reservation_cancelled"], "money after expiry is owed back");
    assert.equal((await credit(db, tenant, late)).obligation_id, owed.obligation_id);

    const over = await online(db, tenant, a, 100000);
    await value(db, "select saldo_configure_v1($1, $2, true, $3, $4) as value",
      [tenant, owner, { max_load_cents: 50000, max_balance_cents: 50000 }, key()]);
    const capped = await credit(db, tenant, over);
    assert.deepEqual([capped.status, capped.failure_reason], ["refund_due", "cap_balance"], "over the cap when it posts");
    assert.equal(await value(db, "select status as value from saldo_load_reservations where id = $1", [over.reservation_id]), "cancelled");
    const replay = await credit(db, tenant, over);
    assert.deepEqual([replay.obligation_id, replay.replayed], [capped.obligation_id, true]);
    assert.equal(await count(db, "saldo_refund_obligations where funding_id in ($1, $2)", [late.funding_id, over.funding_id]), 2);
    assert.equal(await count(db, "saldo_entries where account_id = $1", [a.id]), 0, "an uncreditable load credits nothing");
    const obligation = await db.query("select * from saldo_refund_obligations where id = $1", [capped.obligation_id]);
    assert.deepEqual([obligation.rows[0].stripe_payment_intent, Number(obligation.rows[0].amount_cents)], ["pi_test_saldo1", 100000]);
    await refused(db, "saldo_refused:card_has_balance", () => db.query("delete from loyalty_cards where id = $1", [a.card]));

    const finish = (refund, status, cents = 100000) => value(db,
      "select saldo_finish_refund_obligation_v1($1, $2, $3, $4, $5) as value", [tenant, capped.obligation_id, refund, status, cents]);
    await refused(db, "saldo_refused:refund_mismatch", () => finish("re_test_saldo1", "succeeded", 99999));
    assert.equal((await finish("re_test_saldo1", "pending")).status, "due");
    await refused(db, "saldo_refused:refund_mismatch", () => finish("re_test_other", "succeeded"));
    assert.equal((await finish("re_test_saldo1", "succeeded")).status, "refunded");
    assert.equal((await finish("re_test_saldo1", "succeeded")).status, "refunded", "a repeated answer changes nothing");
  }],
  ["saldo_cash_load_needs_an_open_mxn_shift_and_counts_in_the_drawer", async db => {
    const { id: tenant } = await venue(db);
    const a = await account(db, tenant);
    const cashier = await login(db, tenant, "cashier");
    await refused(db, "saldo_refused:shift", () => till(db, tenant, a, 20000, { cashier }));
    const shift = await openShift(db, tenant);
    const waiter = await login(db, tenant, "waiter");
    await refused(db, "saldo_refused:cashier", () => till(db, tenant, a, 20000, { cashier: waiter }));
    await refused(db, "saldo_refused:credential", () => till(db, tenant, a, 20000, { cashier, digest: "f".repeat(64) }));
    const clientKey = key();
    const loaded = await till(db, tenant, a, 20000, { cashier, clientKey });
    assert.deepEqual([loaded.status, loaded.rail, loaded.folio, loaded.replayed], ["credited", "cash", 1, false]);
    assert.equal((await till(db, tenant, a, 20000, { cashier, clientKey })).replayed, true);
    await refused(db, "saldo_refused:key_reused", () => till(db, tenant, a, 20001, { cashier, clientKey }));
    const row = (await db.query("select cash_shift_id, cashier_id from saldo_fundings where id = $1", [loaded.funding_id])).rows[0];
    assert.deepEqual([row.cash_shift_id, row.cashier_id], [shift, cashier]);
    // As the close does: after the load, not the transaction's start.
    const totals = await value(db, "select cash_shift_totals($1, $2, clock_timestamp()) as value", [tenant, shift]);
    assert.deepEqual([Number(totals.saldoLoads), Number(totals.cashSales), Number(totals.expected)], [200, 0, 300],
      "money in the drawer, not a sale");
    assert.equal(await count(db, "payments where restaurant_id = $1", [tenant]), 0, "a load is never a payment");
    assert.equal(await count(db, "orders where restaurant_id = $1", [tenant]), 0, "nor an order");
    assert.equal((await figures(db, tenant, a.id)).posted, 20000);
  }],
  ["saldo_cash_load_refuses_a_shift_in_another_currency", async db => {
    const { id: tenant } = await venue(db);
    const a = await account(db, tenant);
    const cashier = await login(db, tenant, "cashier");
    await db.query("update restaurants set currency = 'USD' where id = $1", [tenant]);
    await openShift(db, tenant);
    await db.query("update restaurants set currency = 'MXN' where id = $1", [tenant]);
    await refused(db, "saldo_refused:shift_currency", () => till(db, tenant, a, 1000, { cashier }));
  }],
  ["saldo_terminal_reference_is_used_once", async db => {
    const { id: tenant } = await venue(db);
    const a = await account(db, tenant);
    const cashier = await login(db, tenant, "manager");
    await refused(db, "saldo_refused:terminal_ref", () => till(db, tenant, a, 1000, { rail: "terminal", cashier }));
    await refused(db, "saldo_refused:terminal_ref", () => till(db, tenant, a, 1000, { rail: "cash", cashier, ref: "VOUCHER-1" }));
    await refused(db, "saldo_refused:rail", () => till(db, tenant, a, 1000, { rail: "stripe_checkout", cashier }));
    const first = await till(db, tenant, a, 1000, { rail: "terminal", cashier, ref: " VOUCHER-1 " });
    assert.equal(first.source_ref, "VOUCHER-1");
    await refused(db, "saldo_refused:terminal_ref_used", () => till(db, tenant, a, 1000, { rail: "terminal", cashier, ref: "VOUCHER-1" }));
    const other = await venue(db);
    const b = await account(db, other.id);
    const otherCashier = await login(db, other.id, "cashier");
    assert.equal((await till(db, other.id, b, 1000, { rail: "terminal", cashier: otherCashier, ref: "VOUCHER-1" })).status,
      "credited", "a voucher reference is unique per restaurant");
    await refused(db, "saldo_refused:account", () => till(db, tenant, b, 1000, { rail: "terminal", cashier, ref: "VOUCHER-2" }));
    await refused(db, "saldo_refused:cashier", () => till(db, tenant, a, 1000, { rail: "terminal", cashier: otherCashier, ref: "VOUCHER-3" }));
  }],
  ["saldo_frozen_off_and_downgrade_refuse_new_loads", async db => {
    const { id: tenant, owner } = await venue(db);
    const a = await account(db, tenant);
    const cashier = await login(db, tenant, "cashier");
    await openShift(db, tenant);
    const pending = await online(db, tenant, a, 10000);
    await value(db, "select saldo_freeze_v1($1, $2, $3, 'Customer reported the card lost', $4) as value", [tenant, a.id, owner, key()]);
    await refused(db, "saldo_refused:frozen", () => till(db, tenant, a, 1000, { cashier }));
    await refused(db, "saldo_refused:frozen", () => online(db, tenant, a, 1000));
    const b = await account(db, tenant);
    await value(db, "select saldo_configure_v1($1, $2, false, null, $3) as value", [tenant, owner, key()]);
    await refused(db, "saldo_refused:unavailable", () => till(db, tenant, b, 1000, { cashier }));
    await refused(db, "saldo_refused:unavailable", () => online(db, tenant, b, 1000));
    assert.equal((await credit(db, tenant, pending)).status, "credited",
      "a load already reserved still credits on a frozen account after switch-off: its money was received");
    await value(db, "select saldo_configure_v1($1, $2, true, null, $3) as value", [tenant, owner, key()]);
    await db.query("update restaurants set plan = 'carta' where id = $1", [tenant]);
    await refused(db, "saldo_refused:unavailable", () => till(db, tenant, b, 1000, { cashier }));
    await refused(db, "saldo_refused:unavailable", () => online(db, tenant, b, 1000));
  }],
  ["saldo_posting_rechecks_the_card_24h_cap", async db => {
    // Load 1,000 and spend it; a 1,000 reservation expires; a fresh 1,000 is
    // reserved, posted and spent; then the expired one posts: three loads in
    // 24 hours, over the MX$2,000 card cap.
    const { id: tenant } = await venue(db);
    const a = await account(db, tenant);
    await load(db, tenant, a.id, 100000);
    await debit(db, tenant, a.id, a.digest, 100000);
    const stale = await expiredReservation(db, tenant, a.id, 100000);
    await load(db, tenant, a.id, 100000);
    await debit(db, tenant, a.id, a.digest, 100000);
    await refused(db, "saldo_refused:cap_card_24h", () => post(db, tenant, stale));
    // Captured online, the same refusal is the load's one refund obligation.
    const funding = randomUUID();
    await db.query(`insert into saldo_fundings (id, restaurant_id, account_id, reservation_id, rail, amount_cents, source_ref,
        stripe_account_id, livemode, stripe_params, client_key, request_hash)
      values ($1, $2, $3, $4, 'stripe_checkout', 100000, $5, $6, false, '{}', $7, 'contract')`,
      [funding, tenant, a.id, stale, `cs_test_${code()}`, await stripeAccount(db, tenant), key()]);
    const f = (await db.query("select source_ref from saldo_fundings where id = $1", [funding])).rows[0];
    const owed = await credit(db, tenant, { funding_id: funding, session: f.source_ref, account: await stripeAccount(db, tenant),
      amount_cents: 100000 });
    assert.deepEqual([owed.status, owed.failure_reason], ["refund_due", "cap_card_24h"]);
    assert.equal(await count(db, "saldo_refund_obligations where funding_id = $1", [funding]), 1);
    assert.equal((await figures(db, tenant, a.id)).posted, 0, "the third load credited nothing");
  }],
  ["saldo_posting_rechecks_the_venue_24h_cap", async db => {
    const { id: tenant } = await venue(db, { venue_max_loads_24h_cents: 150000 });
    const a = await account(db, tenant);
    const b = await account(db, tenant);
    const stale = await expiredReservation(db, tenant, b.id, 100000);
    await load(db, tenant, a.id, 100000);
    await refused(db, "saldo_refused:cap_venue_24h", () => post(db, tenant, stale));
  }],
  ["saldo_posting_rechecks_the_cashier_24h_caps", async db => {
    const { id: tenant } = await venue(db, { cashier_max_loads_24h_cents: 150000, cashier_max_loads_24h_count: 2 });
    const a = await account(db, tenant);
    const b = await account(db, tenant);
    const cashier = await login(db, tenant, "cashier");
    await load(db, tenant, a.id, 100000, { channel: "cash", cashier });
    const stale = await expiredReservation(db, tenant, b.id, 100000, { channel: "cash", cashier });
    await refused(db, "saldo_refused:cap_cashier", () => post(db, tenant, stale));
    // The count cap too: two loads posted, then a third reserved earlier posts.
    const other = await venue(db, { cashier_max_loads_24h_count: 2 });
    const c = await account(db, other.id);
    const counter = await login(db, other.id, "cashier");
    await load(db, other.id, c.id, 100, { channel: "cash", cashier: counter });
    await load(db, other.id, c.id, 100, { channel: "cash", cashier: counter });
    const third = await expiredReservation(db, other.id, c.id, 100, { channel: "cash", cashier: counter });
    await refused(db, "saldo_refused:cap_cashier", () => post(db, other.id, third));
  }],
  ["saldo_posting_rechecks_the_venue_exposure", async db => {
    // The venue's outstanding saldo is MX$1,500: one MX$1,000 load posted
    // after another reservation expired leaves no room for it to post.
    const { id: tenant } = await venue(db, { venue_max_exposure_cents: 150000 });
    const a = await account(db, tenant);
    const b = await account(db, tenant);
    const stale = await expiredReservation(db, tenant, b.id, 100000);
    await load(db, tenant, a.id, 100000);
    await refused(db, "saldo_refused:cap_venue_exposure", () => post(db, tenant, stale));
  }],
  ["saldo_live_reservation_posts_after_caps_are_lowered", async db => {
    // A reservation that has not expired held its room all along: lowering the
    // card, venue, exposure and cashier caps afterwards does not refuse it.
    const { id: tenant, owner } = await venue(db);
    const a = await account(db, tenant);
    const b = await account(db, tenant);
    const cashier = await login(db, tenant, "cashier");
    await load(db, tenant, a.id, 100000, { channel: "cash", cashier });
    const forA = await reserve(db, tenant, a.id, 100000, { channel: "cash", cashier });
    const forB = await reserve(db, tenant, b.id, 100000);
    await value(db, "select saldo_configure_v1($1, $2, true, $3, $4) as value", [tenant, owner,
      { max_card_loads_24h_cents: 150000, venue_max_loads_24h_cents: 150000, venue_max_exposure_cents: 150000,
        cashier_max_loads_24h_count: 1 }, key()]);
    assert.equal((await post(db, tenant, forA.reservation_id)).kind, "load");
    assert.equal((await post(db, tenant, forB.reservation_id)).kind, "load");
    assert.deepEqual([(await figures(db, tenant, a.id)).posted, (await figures(db, tenant, b.id)).posted], [200000, 100000]);
  }],
  ["saldo_expired_reservation_never_takes_a_live_ones_room", async db => {
    // The live reservation posts without a recheck, so the expired one must
    // count it: on the card, the venue's exposure and day, and the cashier.
    for (const [caps, sameCard, refusal] of [
      [{ max_balance_cents: 150000 }, true, "cap_balance"],
      [{ max_card_loads_24h_cents: 150000 }, true, "cap_card_24h"],
      [{ venue_max_exposure_cents: 150000 }, false, "cap_venue_exposure"],
      [{ venue_max_loads_24h_cents: 150000 }, false, "cap_venue_24h"],
      [{ cashier_max_loads_24h_count: 1 }, false, "cap_cashier"]]) {
      const { id: tenant } = await venue(db, caps);
      const a = await account(db, tenant);
      const b = sameCard ? a : await account(db, tenant);
      const cashier = await login(db, tenant, "cashier");
      const live = await reserve(db, tenant, a.id, 100000, { channel: "cash", cashier });
      const stale = await expiredReservation(db, tenant, b.id, 100000, { channel: "cash", cashier });
      await refused(db, `saldo_refused:${refusal}`, () => post(db, tenant, stale));
      assert.equal((await post(db, tenant, live.reservation_id)).kind, "load", `${refusal}: the live one still posts`);
    }
  }],
  ["saldo_service_role_can_only_bump_recovery_failures", async db => {
    const { id: tenant } = await venue(db);
    const a = await account(db, tenant);
    const cashier = await login(db, tenant, "cashier");
    const credited = await till(db, tenant, a, 1000, { rail: "terminal", cashier, ref: "VOUCHER-R1" });
    const owed = await owedLoad(db, tenant, a, 20000);
    await value(db, "select saldo_finish_refund_obligation_v1($1, $2, 're_test_recover1', 'succeeded', 20000) as value",
      [tenant, owed.obligation]);
    // Settled rows still take the job's failure count.
    for (const [table, id] of [["saldo_fundings", credited.funding_id], ["saldo_refund_obligations", owed.obligation]]) {
      const bumped = await asService(db, `update ${table} set recovery_failures = 3 where id = $1`, [id]);
      assert.equal(bumped.rowCount, 1, `${table}: the recovery job flags a stuck row`);
      assert.equal(await value(db, `select recovery_failures as value from ${table} where id = $1`, [id]), 3);
    }
    // No other column, settled or not.
    for (const [sql, id] of [["update saldo_fundings set amount_cents = 2 where id = $1", credited.funding_id],
      ["update saldo_fundings set status = 'cancelled' where id = $1", credited.funding_id],
      ["update saldo_fundings set folio = 99 where id = $1", credited.funding_id],
      ["update saldo_refund_obligations set status = 'due', completed_at = null where id = $1", owed.obligation],
      ["update saldo_refund_obligations set amount_cents = 1 where id = $1", owed.obligation],
      ["delete from saldo_refund_obligations where id = $1", owed.obligation]]) {
      await asService(db, sql, [id], { denied: true });
    }
    // The guard trigger still freezes the rest for every writer.
    await refused(db, "a settled saldo funding is immutable", () =>
      db.query("update saldo_refund_obligations set status = 'due', completed_at = null where id = $1", [owed.obligation]));
  }],
  ["saldo_failed_refund_reopens_its_obligation", async db => {
    const { id: tenant } = await venue(db);
    const a = await account(db, tenant);
    const owed = await owedLoad(db, tenant, a, 20000);
    await value(db, "select saldo_finish_refund_obligation_v1($1, $2, 're_test_fail1', 'succeeded', 20000) as value",
      [tenant, owed.obligation]);
    const fail = (overrides = {}) => {
      const f = { refund: "re_test_fail1", account: owed.account, livemode: false, cents: 20000, tenant, ...overrides };
      return value(db, "select saldo_fail_refund_obligation_v1($1, $2, $3, $4, $5, $6) as value",
        [f.tenant, owed.obligation, f.refund, f.account, f.livemode, f.cents]);
    };
    for (const wrong of [{ refund: "re_test_other1" }, { account: `acct_${code()}` }, { livemode: true }, { cents: 19999 },
      { refund: "not_a_refund" }]) {
      await refused(db, "saldo_refused:refund_mismatch", () => fail(wrong));
    }
    await refused(db, "saldo_refused:obligation", async () => fail({ tenant: (await restaurant(db)).id }));
    assert.equal((await fail()).status, "failed", "a refund Stripe reversed is owed again");
    assert.equal((await fail()).status, "failed", "delivered again, it changes nothing");
    const row = (await db.query("select status, stripe_refund_id, completed_at from saldo_refund_obligations where id = $1",
      [owed.obligation])).rows[0];
    assert.deepEqual([row.status, row.stripe_refund_id, row.completed_at !== null], ["failed", "re_test_fail1", true]);
    assert.equal((await value(db, "select saldo_finish_refund_obligation_v1($1, $2, 're_test_fail1', 'succeeded', 20000) as value",
      [tenant, owed.obligation])).status, "failed", "a late succeeded answer does not settle it again");
    // A due obligation whose refund failed before we recorded it takes the refund's id.
    const due = await owedLoad(db, tenant, a, 30000);
    const direct = await value(db, "select saldo_fail_refund_obligation_v1($1, $2, 're_test_fail2', $3, false, 30000) as value",
      [tenant, due.obligation, due.account]);
    assert.deepEqual([direct.status, direct.stripe_refund_id], ["failed", "re_test_fail2"]);
  }],
  ["saldo_fundings_are_written_once", async db => {
    const { id: tenant } = await venue(db);
    const a = await account(db, tenant);
    const cashier = await login(db, tenant, "cashier");
    const loaded = await till(db, tenant, a, 1000, { rail: "terminal", cashier, ref: "VOUCHER-9" });
    for (const write of ["update saldo_fundings set amount_cents = 2000 where id = $1",
      "update saldo_fundings set status = 'cancelled' where id = $1", "delete from saldo_fundings where id = $1"]) {
      await db.query("savepoint immutable");
      await assert.rejects(db.query(write, [loaded.funding_id]), /immutable|never deleted/);
      await db.query("rollback to savepoint immutable");
    }
  }],
];
