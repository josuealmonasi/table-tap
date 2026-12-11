import assert from "node:assert/strict";
import { refused, value } from "./fixtures.mjs";
import {
  account, bonus, debit, digest, figures, hold, key, load, login, post, reserve, venue,
} from "./saldo-fixtures.mjs";

// Saldo controls (PR 2 of 6): the pilot caps under the lock, a lost card's
// freeze and reissue, and deletions that would orphan a balance.

const freeze = (db, tenant, account, actor, clientKey = key()) =>
  value(db, "select saldo_freeze_v1($1, $2, $3, 'Customer reported the card lost', $4) as value",
    [tenant, account, actor, clientKey]);
const reissue = (db, tenant, account, actor, approver, evidence = "Ticket F-1042", clientKey = key()) =>
  value(db, "select saldo_reissue_card_v1($1, $2, $3, $4, $5, 'Card lost; claimant showed the receipt', $6) as value",
    [tenant, account, actor, approver, evidence, clientKey]);

export const saldoControlCases = [
  ["saldo_caps_per_load_and_balance", async db => {
    const { id: tenant } = await venue(db);
    const a = await account(db, tenant);
    await refused(db, "saldo_refused:cap_load", () => reserve(db, tenant, a.id, 100001));
    await refused(db, "saldo_refused:cap_load", () => reserve(db, tenant, a.id, 0));
    await load(db, tenant, a.id, 100000);
    const pending = await reserve(db, tenant, a.id, 100000);
    // Posted 1,000 + pending 1,000 fills the MX$2,000 balance: pending reserves headroom.
    await refused(db, "saldo_refused:cap_balance", () => reserve(db, tenant, a.id, 100));
    await refused(db, "saldo_refused:cap_balance", () => bonus(db, tenant, a.id, 100));
    await post(db, tenant, pending.reservation_id);
    assert.equal((await figures(db, tenant, a.id)).posted, 200000);
    await refused(db, "saldo_refused:cap_balance", () => reserve(db, tenant, a.id, 100));
  }],
  ["saldo_cap_rolling_24_hours_counts_pending", async db => {
    const { id: tenant } = await venue(db);
    const a = await account(db, tenant);
    await load(db, tenant, a.id, 100000);
    await debit(db, tenant, a.id, a.digest, 100000);
    const pending = await reserve(db, tenant, a.id, 100000);
    // Balance is 0, but 2,000 was loaded or is pending today.
    await refused(db, "saldo_refused:cap_card_24h", () => reserve(db, tenant, a.id, 100));
    await value(db, "select saldo_cancel_load_v1($1, $2, 'Customer left') as value", [tenant, pending.reservation_id]);
    assert.equal((await reserve(db, tenant, a.id, 100000)).status, "pending", "a cancelled load frees its headroom");
    // Window edges on a fresh card: 25 hours ago and an expired pending load
    // do not count; 23 hours ago does.
    const b = await account(db, tenant);
    await db.query(`insert into saldo_load_reservations (restaurant_id, account_id, amount_cents, channel, status,
        expires_at, posted_at, created_at, client_key, request_hash) values
      ($1, $2, 150000, 'online', 'posted', now() - interval '25 hours', now() - interval '25 hours', now() - interval '26 hours', $3, 'x'),
      ($1, $2, 150000, 'online', 'posted', now() - interval '23 hours', now() - interval '23 hours', now() - interval '23 hours', $4, 'x'),
      ($1, $2, 150000, 'online', 'pending', now() - interval '1 minute', null, now() - interval '2 hours', $5, 'x')`,
    [tenant, b.id, key(), key(), key()]);
    assert.equal((await reserve(db, tenant, b.id, 50000)).status, "pending");
    await refused(db, "saldo_refused:cap_card_24h", () => reserve(db, tenant, b.id, 100));
  }],
  ["saldo_caps_venue_and_cashier", async db => {
    const { id: tenant } = await venue(db, { venue_max_exposure_cents: 150000, cashier_max_loads_24h_count: 1 });
    const a = await account(db, tenant);
    const b = await account(db, tenant);
    const cashier = await login(db, tenant, "cashier");
    const waiter = await login(db, tenant, "waiter");
    await load(db, tenant, a.id, 100000, { channel: "cash", cashier });
    await refused(db, "saldo_refused:cap_venue_exposure", () => reserve(db, tenant, b.id, 60000));
    await refused(db, "saldo_refused:cap_cashier", () => reserve(db, tenant, b.id, 100, { channel: "cash", cashier }));
    await refused(db, "saldo_refused:cashier", () => reserve(db, tenant, b.id, 100, { channel: "cash", cashier: waiter }));
    await refused(db, "saldo_refused:cashier", () => reserve(db, tenant, b.id, 100, { channel: "cash" }));
    await refused(db, "saldo_refused:cashier", () => reserve(db, tenant, b.id, 100, { cashier }));
    assert.equal((await reserve(db, tenant, b.id, 50000)).status, "pending");
    const { id: busy } = await venue(db, { venue_max_loads_24h_cents: 150000 });
    const c = await account(db, busy);
    const d = await account(db, busy);
    await load(db, busy, c.id, 100000);
    await refused(db, "saldo_refused:cap_venue_24h", () => reserve(db, busy, d.id, 60000));
  }],
  ["saldo_frozen_account_refuses_and_needs_a_manager", async db => {
    const { id: tenant, owner } = await venue(db);
    const a = await account(db, tenant);
    await load(db, tenant, a.id, 50000);
    const h = await hold(db, tenant, a.id, a.digest, 1000);
    const cashier = await login(db, tenant, "cashier");
    const manager = await login(db, tenant, "manager");
    await refused(db, "saldo_refused:role", () => freeze(db, tenant, a.id, cashier));
    const freezeKey = key();
    assert.equal((await freeze(db, tenant, a.id, manager, freezeKey)).status, "frozen");
    assert.equal((await freeze(db, tenant, a.id, manager, freezeKey)).replayed, true);
    await refused(db, "saldo_refused:already_frozen", () => freeze(db, tenant, a.id, manager));
    await refused(db, "saldo_refused:frozen", () => reserve(db, tenant, a.id, 100));
    await refused(db, "saldo_refused:frozen", () => bonus(db, tenant, a.id, 100));
    await refused(db, "saldo_refused:frozen", () => hold(db, tenant, a.id, a.digest, 100));
    await refused(db, "saldo_refused:frozen", () => debit(db, tenant, a.id, a.digest, 100));
    await refused(db, "saldo_refused:frozen", () => debit(db, tenant, a.id, a.digest, 1000, { hold: h.hold_id }));
    assert.equal((await value(db, "select saldo_release_hold_v1($1, $2) as value", [tenant, h.hold_id])).status, "released");
    // Unfreezing needs two different people, each a manager or owner.
    const unfreeze = (actor, approver, clientKey = key()) =>
      value(db, "select saldo_unfreeze_v1($1, $2, $3, $4, 'Card found by the customer', $5) as value",
        [tenant, a.id, actor, approver, clientKey]);
    await refused(db, "saldo_refused:same_approver", () => unfreeze(manager, manager));
    await refused(db, "saldo_refused:same_approver", () => unfreeze(manager, null));
    await refused(db, "saldo_refused:role", () => unfreeze(manager, cashier));
    await refused(db, "saldo_refused:role", () => unfreeze(cashier, manager));
    await refused(db, "saldo_refused:frozen", () => debit(db, tenant, a.id, a.digest, 100));
    const unfreezeKey = key();
    assert.equal((await unfreeze(manager, owner, unfreezeKey)).status, "active");
    assert.equal((await unfreeze(manager, owner, unfreezeKey)).replayed, true);
    await refused(db, "saldo_refused:key_reused", () => unfreeze(owner, manager, unfreezeKey));
    assert.equal((await debit(db, tenant, a.id, a.digest, 100)).amount_cents, 100);
    assert.deepEqual((await db.query(`select action, actor_id, approver_id from saldo_audit where account_id = $1
      order by created_at`, [a.id])).rows, [
      { action: "freeze", actor_id: manager, approver_id: null },
      { action: "unfreeze", actor_id: manager, approver_id: owner },
    ]);
  }],
  ["saldo_reissue_needs_a_second_approver_and_keeps_the_journal", async db => {
    const { id: tenant, owner } = await venue(db);
    const a = await account(db, tenant);
    const manager = await login(db, tenant, "manager");
    const cashier = await login(db, tenant, "cashier");
    await load(db, tenant, a.id, 100000);
    await bonus(db, tenant, a.id, 5000);
    await debit(db, tenant, a.id, a.digest, 20000);
    const pending = await reserve(db, tenant, a.id, 50000);
    const books = () => db.query(`select id, kind, amount_cents, delta_cents, paid_delta_cents, bonus_delta_cents
      from saldo_entries where account_id = $1 order by created_at, id`, [a.id]).then(r => r.rows);
    const before = await books();
    await refused(db, "saldo_refused:not_frozen", () => reissue(db, tenant, a.id, manager, owner));
    await freeze(db, tenant, a.id, manager);
    await refused(db, "saldo_refused:same_approver", () => reissue(db, tenant, a.id, manager, manager));
    await refused(db, "saldo_refused:role", () => reissue(db, tenant, a.id, manager, cashier));
    await refused(db, "saldo_refused:evidence", () => reissue(db, tenant, a.id, manager, owner, " "));
    const reissueKey = key();
    const done = await reissue(db, tenant, a.id, manager, owner, "Ticket F-1042", reissueKey);
    assert.match(done.code, /^[0-9A-F]{32}$/);
    assert.equal(done.card_id, a.card, "the same card, so the same account");
    assert.deepEqual(await reissue(db, tenant, a.id, manager, owner, "Ticket F-1042", reissueKey), { ...done, replayed: true });
    await refused(db, "saldo_refused:key_reused", () => reissue(db, tenant, a.id, manager, owner, "Ticket F-9", reissueKey));
    const fresh = await digest(db, a.card);
    assert.notEqual(fresh, a.digest);
    await refused(db, "saldo_refused:credential", () => debit(db, tenant, a.id, a.digest, 100));
    await refused(db, "saldo_refused:credential", () => hold(db, tenant, a.id, a.digest, 100));
    assert.deepEqual(await books(), before, "rotation never rewrites the journal");
    assert.deepEqual(await figures(db, tenant, a.id),
      { posted: 85000, paid: 85000, bonus: 0, held: 0, pending: 50000, available: 85000 });
    // Limits carry over: 1,000 loaded and 500 pending today on this account.
    await refused(db, "saldo_refused:cap_card_24h", () => reserve(db, tenant, a.id, 50001));
    await post(db, tenant, pending.reservation_id);
    assert.equal((await debit(db, tenant, a.id, fresh, 100)).amount_cents, 100);
    const audit = await value(db, `select row_to_json(x) as value from (select actor_id, approver_id, evidence_ref
      from saldo_audit where account_id = $1 and action = 'reissue') x`, [a.id]);
    assert.deepEqual(audit, { actor_id: manager, approver_id: owner, evidence_ref: "Ticket F-1042" });
  }],
  ["saldo_blocks_deleting_a_card_or_restaurant_with_a_balance", async db => {
    const { id: tenant } = await venue(db);
    const a = await account(db, tenant);
    await load(db, tenant, a.id, 10000);
    await refused(db, "saldo_refused:card_has_balance", () => db.query("delete from loyalty_cards where id = $1", [a.card]));
    await refused(db, "saldo_refused:restaurant_has_balance", () => db.query("delete from restaurants where id = $1", [tenant]));
    assert.equal((await value(db, "select admin_delete_restaurant($1, true) as value", [tenant])).outcome, "saldo");
    await debit(db, tenant, a.id, a.digest, 10000);
    const pending = await reserve(db, tenant, a.id, 100);
    await refused(db, "saldo_refused:card_has_balance", () => db.query("delete from loyalty_cards where id = $1", [a.card]));
    await value(db, "select saldo_cancel_load_v1($1, $2, 'not paid') as value", [tenant, pending.reservation_id]);
    // Settled: the card goes, the account and its books stay, unlinked.
    await db.query("delete from loyalty_cards where id = $1", [a.card]);
    assert.equal(await value(db, "select card_id as value from saldo_accounts where id = $1", [a.id]), null);
    assert.equal(await value(db, "select count(*)::int as value from saldo_entries where account_id = $1", [a.id]), 2);
    await refused(db, "saldo_refused:credential", () => debit(db, tenant, a.id, a.digest, 1));
    // And a restaurant with settled saldo deletes, its books cascading.
    await db.query("delete from restaurants where id = $1", [tenant]);
    assert.equal(await value(db, "select count(*)::int as value from saldo_entries where account_id = $1", [a.id]), 0);
  }],
];
