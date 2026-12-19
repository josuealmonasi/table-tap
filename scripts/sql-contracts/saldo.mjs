import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { code, refused, restaurant, row, value } from "./fixtures.mjs";
import {
  account, balance, bonus, debit, figures, hold, key, load, login, post, reserve, venue,
} from "./saldo-fixtures.mjs";

// Saldo ledger (PR 2 of 6): the journal is the balance, bonus is spent first,
// holds lower available only, a client key replays or refuses, and no row of
// the books can be changed. Caps and lost-card controls: saldo-controls.mjs.

const count = (db, sql, args) => value(db, `select count(*)::int as value from ${sql}`, args);

export const saldoLedgerCases = [
  ["saldo_off_by_default_and_by_tier", async db => {
    const { id: tenant } = await restaurant(db);
    const owner = await login(db, tenant, "owner_id");
    assert.equal(await value(db, "select saldo_available_v1($1) as value", [tenant]), false, "no settings row is off");
    const card = await value(db, "insert into loyalty_cards (restaurant_id, code, goal) values ($1, $2, 2) returning id as value", [tenant, code()]);
    await refused(db, "saldo_refused:unavailable", () => db.query("select saldo_open_account_v1($1, $2)", [tenant, card]));
    for (const plan of ["carta", "caja"]) {
      await db.query("update restaurants set plan = $2 where id = $1", [tenant, plan]);
      await refused(db, "saldo_refused:plan", () =>
        db.query("select saldo_configure_v1($1, $2, true, null, $3)", [tenant, owner, key()]));
    }
    await db.query("update restaurants set plan = 'servicio' where id = $1", [tenant]);
    const manager = await login(db, tenant, "manager");
    await refused(db, "saldo_refused:role", () =>
      db.query("select saldo_configure_v1($1, $2, true, null, $3)", [tenant, manager, key()]));
    await value(db, "select saldo_configure_v1($1, $2, true, null, $3) as value", [tenant, owner, key()]);
    assert.equal(await value(db, "select saldo_available_v1($1) as value", [tenant]), true);
    const settings = await row(db, "select * from saldo_settings where restaurant_id = $1", [tenant]);
    assert.deepEqual([settings.max_load_cents, settings.max_balance_cents, settings.max_card_loads_24h_cents].map(Number),
      [100000, 200000, 200000], "pilot caps by default");
    await refused(db, "saldo_refused:caps", () => db.query("select saldo_configure_v1($1, $2, true, $3, $4)",
      [tenant, owner, { max_load_cents: "lots" }, key()]));
    await db.query("savepoint raise_cap");
    await assert.rejects(db.query("select saldo_configure_v1($1, $2, true, $3, $4)",
      [tenant, owner, { max_balance_cents: 200001 }, key()]), { code: "23514" }, "a pilot cap cannot be raised");
    await db.query("rollback to savepoint raise_cap");
    assert.equal(await count(db, "saldo_audit where restaurant_id = $1 and action = 'configure'", [tenant]), 1);
  }],
  ["saldo_downgrade_stops_loads_not_spending", async db => {
    const { id: tenant } = await venue(db);
    const a = await account(db, tenant);
    await load(db, tenant, a.id, 50000);
    await db.query("update restaurants set plan = 'carta' where id = $1", [tenant]);
    await refused(db, "saldo_refused:unavailable", () => reserve(db, tenant, a.id, 100));
    await refused(db, "saldo_refused:unavailable", () => bonus(db, tenant, a.id, 100));
    assert.equal((await debit(db, tenant, a.id, a.digest, 1000)).amount_cents, 1000);
    assert.equal((await figures(db, tenant, a.id)).posted, 49000);
  }],
  ["saldo_bonus_is_spent_first_then_paid_oldest_first", async db => {
    const { id: tenant } = await venue(db);
    const a = await account(db, tenant);
    await load(db, tenant, a.id, 50000);
    await bonus(db, tenant, a.id, 10000);
    await load(db, tenant, a.id, 20000);
    const spent = await debit(db, tenant, a.id, a.digest, 15000);
    assert.deepEqual([spent.paid_cents, spent.bonus_cents], [-5000, -10000]);
    // A bonus granted after the paid lots is still spent before them.
    await bonus(db, tenant, a.id, 3000);
    const next = await debit(db, tenant, a.id, a.digest, 4000);
    assert.deepEqual([next.paid_cents, next.bonus_cents], [-1000, -3000]);
    assert.deepEqual(await figures(db, tenant, a.id),
      { posted: 64000, paid: 64000, bonus: 0, held: 0, pending: 0, available: 64000 });
    // Paid draws went to the oldest paid lot; the later one is untouched.
    const lots = (await db.query(`select l.kind, l.amount_cents::int amount, coalesce(sum(d.amount_cents), 0)::int drawn
      from saldo_lots l left join saldo_lot_draws d on d.lot_id = l.id where l.account_id = $1
      group by l.id order by l.created_at, l.id`, [a.id])).rows;
    assert.deepEqual(lots.map(l => [l.kind, l.amount, l.drawn]),
      [["paid", 50000, 6000], ["bonus", 10000, 10000], ["paid", 20000, 0], ["bonus", 3000, 3000]]);
    await refused(db, "saldo_refused:insufficient", () => debit(db, tenant, a.id, a.digest, 64001));
  }],
  ["saldo_holds_lower_available_only", async db => {
    const { id: tenant } = await venue(db);
    const a = await account(db, tenant);
    await load(db, tenant, a.id, 50000);
    const h = await hold(db, tenant, a.id, a.digest, 30000);
    assert.deepEqual(await figures(db, tenant, a.id),
      { posted: 50000, paid: 50000, bonus: 0, held: 30000, pending: 0, available: 20000 });
    await refused(db, "saldo_refused:insufficient", () => debit(db, tenant, a.id, a.digest, 20001));
    await refused(db, "saldo_refused:insufficient", () => hold(db, tenant, a.id, a.digest, 20001));
    await refused(db, "saldo_refused:hold_amount", () => debit(db, tenant, a.id, a.digest, 29999, { hold: h.hold_id }));
    const captured = await debit(db, tenant, a.id, a.digest, 30000, { hold: h.hold_id });
    assert.equal(captured.amount_cents, 30000);
    assert.equal(await value(db, "select status as value from saldo_holds where id = $1", [h.hold_id]), "captured");
    await refused(db, "saldo_refused:hold", () => debit(db, tenant, a.id, a.digest, 30000, { hold: h.hold_id }));
    const released = await hold(db, tenant, a.id, a.digest, 5000);
    assert.equal((await value(db, "select saldo_release_hold_v1($1, $2) as value", [tenant, released.hold_id])).status, "released");
    assert.equal((await value(db, "select saldo_release_hold_v1($1, $2) as value", [tenant, released.hold_id])).status, "released");
    // An expired hold neither reserves funds nor can be captured.
    const expired = await value(db, `insert into saldo_holds (restaurant_id, account_id, amount_cents, expires_at,
        source_type, source_ref, client_key, request_hash)
      values ($1, $2, 1000, now() - interval '1 minute', 'contract', 'expired', $3, 'x') returning id as value`, [tenant, a.id, key()]);
    assert.equal((await figures(db, tenant, a.id)).available, 20000);
    await refused(db, "saldo_refused:hold_expired", () => debit(db, tenant, a.id, a.digest, 1000, { hold: expired }));
  }],
  ["saldo_client_key_replays_or_refuses", async db => {
    const { id: tenant } = await venue(db);
    const a = await account(db, tenant);
    const reserveKey = key();
    const first = await reserve(db, tenant, a.id, 40000, { clientKey: reserveKey });
    assert.deepEqual(await reserve(db, tenant, a.id, 40000, { clientKey: reserveKey }), { ...first, replayed: true });
    await refused(db, "saldo_refused:key_reused", () => reserve(db, tenant, a.id, 40001, { clientKey: reserveKey }));
    const postKey = key();
    const ref = randomUUID();
    const posted = await post(db, tenant, first.reservation_id, { ref, clientKey: postKey });
    assert.deepEqual(await post(db, tenant, first.reservation_id, { ref, clientKey: postKey }), { ...posted, replayed: true });
    await refused(db, "saldo_refused:key_reused", () => post(db, tenant, first.reservation_id, { clientKey: postKey }));
    await refused(db, "saldo_refused:already_posted", () => post(db, tenant, first.reservation_id));
    // One funding source credits once, even through another reservation.
    const second = await reserve(db, tenant, a.id, 100);
    await db.query("savepoint same_source");
    await assert.rejects(post(db, tenant, second.reservation_id, { ref }), { code: "23505" });
    await db.query("rollback to savepoint same_source");
    const spendKey = key();
    const sale = randomUUID();
    const spent = await debit(db, tenant, a.id, a.digest, 1000, { ref: sale, clientKey: spendKey });
    assert.deepEqual(await debit(db, tenant, a.id, a.digest, 1000, { ref: sale, clientKey: spendKey }), { ...spent, replayed: true });
    await refused(db, "saldo_refused:key_reused", () => debit(db, tenant, a.id, a.digest, 1001, { ref: sale, clientKey: spendKey }));
    // The same sale cannot be debited twice under a new key either.
    await db.query("savepoint same_sale");
    await assert.rejects(debit(db, tenant, a.id, a.digest, 1000, { ref: sale }), { code: "23505" });
    await db.query("rollback to savepoint same_sale");
    assert.equal(await count(db, "saldo_entries where account_id = $1 and kind = 'spend'", [a.id]), 1);
    assert.equal((await figures(db, tenant, a.id)).posted, 39000);
  }],
  ["saldo_refuses_another_restaurant", async db => {
    const { id: tenant } = await venue(db);
    const { id: other, owner: otherOwner } = await venue(db);
    const a = await account(db, tenant);
    await load(db, tenant, a.id, 10000);
    const foreignCard = await value(db, "insert into loyalty_cards (restaurant_id, code, goal) values ($1, $2, 2) returning id as value", [other, code()]);
    await refused(db, "saldo_refused:card", () => db.query("select saldo_open_account_v1($1, $2)", [tenant, foreignCard]));
    assert.equal(await balance(db, other, a.id), null);
    await refused(db, "saldo_refused:account", () => reserve(db, other, a.id, 100));
    await refused(db, "saldo_refused:account", () => bonus(db, other, a.id, 100));
    await refused(db, "saldo_refused:account", () => debit(db, other, a.id, a.digest, 100));
    await refused(db, "saldo_refused:account", () => hold(db, other, a.id, a.digest, 100));
    await refused(db, "saldo_refused:account", () => db.query("select saldo_accept_terms_v1($1, $2, 'v', $3, $4)",
      [other, a.id, "a".repeat(64), key()]));
    await refused(db, "saldo_refused:account", () => db.query("select saldo_freeze_v1($1, $2, $3, 'lost card', $4)",
      [other, a.id, otherOwner, key()]));
    const pending = await reserve(db, tenant, a.id, 100);
    await refused(db, "saldo_refused:reservation", () => post(db, other, pending.reservation_id));
    await refused(db, "saldo_refused:reservation", () =>
      db.query("select saldo_cancel_load_v1($1, $2, 'x')", [other, pending.reservation_id]));
    // Another restaurant's owner cannot act here.
    await refused(db, "saldo_refused:role", () => db.query("select saldo_freeze_v1($1, $2, $3, 'lost card', $4)",
      [tenant, a.id, otherOwner, key()]));
    assert.equal((await figures(db, tenant, a.id)).posted, 10000);
  }],
  ["saldo_books_are_immutable_and_server_only", async db => {
    const { id: tenant } = await venue(db);
    const a = await account(db, tenant);
    const spent = await (async () => { await load(db, tenant, a.id, 10000); return debit(db, tenant, a.id, a.digest, 500); })();
    const immutable = "saldo ledger rows are immutable";
    await refused(db, immutable, () => db.query("update saldo_entries set amount_cents = 1 where id = $1", [spent.entry_id]));
    await refused(db, immutable, () => db.query("delete from saldo_entries where id = $1", [spent.entry_id]));
    await refused(db, immutable, () => db.query("update saldo_lots set amount_cents = 1 where account_id = $1", [a.id]));
    await refused(db, immutable, () => db.query("delete from saldo_lot_draws where entry_id = $1", [spent.entry_id]));
    await refused(db, immutable, () => db.query("delete from saldo_terms_acceptances where account_id = $1", [a.id]));
    await refused(db, "saldo rows are never deleted", () => db.query("delete from saldo_accounts where id = $1", [a.id]));
    await refused(db, "saldo account identity is immutable", () =>
      db.query("update saldo_accounts set currency = currency, restaurant_id = gen_random_uuid() where id = $1", [a.id]));
    await refused(db, "a settled saldo load reservation is immutable", () =>
      db.query("update saldo_load_reservations set status = 'cancelled', cancelled_at = now(), posted_at = null where account_id = $1", [a.id]));
    const grants = await row(db, `select
      bool_or(has_table_privilege('service_role', t, 'INSERT,UPDATE,DELETE,TRUNCATE')) server_writes,
      bool_and(has_table_privilege('service_role', t, 'SELECT')) server_reads,
      bool_or(has_table_privilege('anon', t, 'SELECT,INSERT,UPDATE,DELETE')) anon_any,
      bool_or(has_table_privilege('authenticated', t, 'SELECT,INSERT,UPDATE,DELETE')) client_any,
      bool_and((select relrowsecurity from pg_class where oid = t::regclass)) rls
      from unnest(array['saldo_settings', 'saldo_accounts', 'saldo_terms_acceptances', 'saldo_load_reservations',
        'saldo_holds', 'saldo_entries', 'saldo_lots', 'saldo_lot_draws', 'saldo_audit']) t`);
    assert.deepEqual(grants, { server_writes: false, server_reads: true, anon_any: false, client_any: false, rls: true });
    const callable = await row(db, `select bool_or(has_function_privilege('anon', p.oid, 'EXECUTE')
        or has_function_privilege('authenticated', p.oid, 'EXECUTE')) client_calls
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname like 'saldo\\_%'`);
    assert.equal(callable.client_calls, false);
  }],
];
