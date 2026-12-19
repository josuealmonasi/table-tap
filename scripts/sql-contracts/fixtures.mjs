import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

export const actor = "sql-contract@example.invalid";

export function code() {
  return randomUUID().replaceAll("-", "").slice(0, 12).toUpperCase();
}

export async function row(db, sql, args) {
  const result = await db.query(sql, args);
  assert.equal(result.rows.length, 1, "expected exactly one row");
  return result.rows[0];
}

export async function value(db, sql, args) {
  return (await row(db, sql, args)).value;
}

export async function flush(db) {
  // Cases never commit, so explicitly run any initially deferred triggers.
  await db.query("set constraints all immediate");
  await db.query("set constraints all deferred");
}

export async function refused(db, message, write) {
  await db.query("savepoint refusal");
  try {
    await assert.rejects(async () => {
      await write();
      await flush(db);
    }, { code: "P0001", message });
  } finally {
    await db.query("rollback to savepoint refusal");
    await db.query("release savepoint refusal");
  }
}

export async function restaurant(db, { journal = false, print = false } = {}) {
  const account = `acct_${code()}`;
  const id = await value(db, `insert into restaurants
    (name, plan, plan_status, currency, stripe_account_id, account_journal_started_at, auto_print_kitchen)
    values ('SQL contract fixture', 'casa', 'active', 'MXN', $1, case when $2 then now() end, $3)
    returning id as value`, [account, journal, print]);
  return { id, account };
}

export function order(db, tenant, {
  total = 100, tip = 0, status = "received", paid = false, table = null, session = null,
  created = null, service = 0, writtenOff = false,
} = {}) {
  return value(db, `insert into orders (restaurant_id, subtotal, total, tip, status, paid, table_id, session_id,
      created_at, service_fee, written_off)
    values ($1, $2::numeric - $3::numeric - $9::numeric, $2, $3, $4, $5, $6, $7,
      coalesce($8::timestamptz, now()), $9, $10)
    returning id as value`, [tenant, total, tip, status, paid, table, session, created, service, writtenOff]);
}

export async function sitting(db, tenant) {
  const table = await value(db, "insert into restaurant_tables (restaurant_id, label) values ($1, $2) returning id as value",
    [tenant, code()]);
  const session = await value(db, "insert into table_sessions (restaurant_id, table_id) values ($1, $2) returning id as value",
    [tenant, table]);
  return { table, session };
}

export function customer(db, tenant) {
  return value(db, `insert into customer_accounts (restaurant_id, name, code, credit_limit, opened_by)
    values ($1, 'Contract customer', $2, 200, $3) returning id as value`, [tenant, code(), actor]);
}

export function checkout(db, tenant, sale, {
  status = "open", session = `cs_${code()}`, intent = null, currency = "MXN", account = `acct_${code()}`,
  created = null,
} = {}) {
  return value(db, `insert into diner_checkouts (restaurant_id, stripe_session_id, stripe_payment_intent,
      stripe_account_id, livemode, currency, amount_cents, metadata, order_ids, status, created_at)
    values ($1, $2, $3, $4, false, $5, 10000, jsonb_build_object('order_id', $6::uuid), array[$6], $7,
      coalesce($8::timestamptz, now()))
    returning id as value`, [tenant, session, intent, account, currency, sale, status, created]);
}
