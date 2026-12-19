import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { actor, code, restaurant, value } from "./fixtures.mjs";

// Saldo, PR 2 of 6 (schema.sql, "Saldo, PR 2 of 6"): shared fixtures for the
// ledger and control cases. Every case runs in a transaction that is rolled
// back, so nothing here is ever left behind.

export const key = () => `contract-${randomUUID()}`;
export const TEXT_HASH = "a".repeat(64);

/** A login of this restaurant: its owner (owner_id) or a staff role. */
export async function login(db, tenant, role) {
  const id = randomUUID();
  await db.query("insert into auth.users(id, email, aud, role) values ($1, $2, 'authenticated', 'authenticated')",
    [id, `contract-${id}@example.invalid`]);
  if (role === "owner_id") await db.query("update restaurants set owner_id = $2 where id = $1", [tenant, id]);
  else await db.query("insert into staff (restaurant_id, user_id, email, role) values ($1, $2, $3, $4)",
    [tenant, id, `contract-${id}@example.invalid`, role]);
  return id;
}

/** A Casa restaurant whose owner switched saldo on, with optional caps. */
export async function venue(db, caps = null) {
  const { id } = await restaurant(db);
  const owner = await login(db, id, "owner_id");
  const set = await value(db, "select saldo_configure_v1($1, $2, true, $3, $4) as value", [id, owner, caps, key()]);
  assert.equal(set.settings.enabled, true);
  return { id, owner };
}

/** A card with an open account and accepted terms; its digest is the credential. */
export async function account(db, tenant) {
  const card = await value(db, "insert into loyalty_cards (restaurant_id, code, goal) values ($1, $2, 2) returning id as value",
    [tenant, code()]);
  const opened = await value(db, "select saldo_open_account_v1($1, $2) as value", [tenant, card]);
  assert.equal(opened.created, true);
  await value(db, "select saldo_accept_terms_v1($1, $2, 'saldo-v1', $3, $4) as value",
    [tenant, opened.account_id, TEXT_HASH, key()]);
  return { card, id: opened.account_id, digest: await digest(db, card) };
}

export const digest = (db, card) =>
  value(db, "select credential_digest as value from loyalty_cards where id = $1", [card]);

export function reserve(db, tenant, account, cents, { channel = "online", cashier = null, clientKey = key() } = {}) {
  return value(db, `select saldo_reserve_load_v1($1, $2, $3, $4, $5, now() + interval '1 hour', $6) as value`,
    [tenant, account, cents, channel, cashier, clientKey]);
}

export function post(db, tenant, reservation, { ref = randomUUID(), clientKey = key() } = {}) {
  return value(db, "select saldo_post_load_v1($1, $2, 'contract', $3, $4, $5) as value",
    [tenant, reservation, ref, actor, clientKey]);
}

/** Reserve and post in one go, as a cash load at the till would. */
export async function load(db, tenant, account, cents, options = {}) {
  const reserved = await reserve(db, tenant, account, cents, options);
  return post(db, tenant, reserved.reservation_id);
}

export function bonus(db, tenant, account, cents, clientKey = key()) {
  return value(db, "select saldo_post_bonus_v1($1, $2, $3, 'promotion', $4, $5, $6) as value",
    [tenant, account, cents, randomUUID(), actor, clientKey]);
}

export function debit(db, tenant, account, credential, cents, { hold = null, ref = randomUUID(), clientKey = key() } = {}) {
  return value(db, "select saldo_debit_v1($1, $2, $3, $4, $5, 'contract', $6, $7, $8) as value",
    [tenant, account, credential, cents, hold, ref, actor, clientKey]);
}

export function hold(db, tenant, account, credential, cents, clientKey = key()) {
  return value(db, `select saldo_place_hold_v1($1, $2, $3, $4, now() + interval '30 minutes', 'contract', $5, $6) as value`,
    [tenant, account, credential, cents, randomUUID(), clientKey]);
}

export const balance = (db, tenant, account) =>
  value(db, "select saldo_balance_v1($1, $2) as value", [tenant, account]);

/** What a balance reads as, in centavos, without ids. */
export async function figures(db, tenant, account) {
  const b = await balance(db, tenant, account);
  return { posted: b.posted_cents, paid: b.paid_cents, bonus: b.bonus_cents, held: b.held_cents,
    pending: b.pending_cents, available: b.available_cents };
}
