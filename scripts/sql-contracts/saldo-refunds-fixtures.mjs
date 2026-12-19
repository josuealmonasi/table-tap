import assert from "node:assert/strict";
import { code, value } from "./fixtures.mjs";
import { account, key, login, venue } from "./saldo-fixtures.mjs";
import { credit, online } from "./saldo-loads.mjs";

// Saldo, PR 5b: what the refund cases share. `f` is a venue with its owner, a
// manager, and one card whose account takes the top-ups.

export async function desk(db) {
  const { id: tenant, owner } = await venue(db);
  return { tenant, owner, manager: await login(db, tenant, "manager"), card: await account(db, tenant) };
}

/** A top-up paid online and credited, on its own charge. */
export async function onlineLoad(db, f, cents) {
  const load = await online(db, f.tenant, f.card, cents);
  const intent = `pi_test_${code()}`;
  assert.equal((await credit(db, f.tenant, load, { intent })).status, "credited");
  return { ...load, intent };
}

/** POST /api/saldo/refund, as the manager unless told otherwise. */
export const refund = (db, f, funding, cents, { ref = null, actor = f.manager, tenant = f.tenant, clientKey = key() } = {}) =>
  value(db, "select saldo_refund_load_v1($1, $2, $3, $4, $5, $6) as value", [tenant, funding, cents, ref, actor, clientKey]);

/** POST /api/saldo/refund/settle. `target` is what a refund or its settlement answered. */
export const settle = (db, f, target, action, { ref = null, actor = f.manager, tenant = f.tenant, clientKey = key() } = {}) =>
  value(db, "select saldo_settle_refund_v1($1, $2, $3, $4, $5, $6, $7) as value", [tenant,
    target.kind === "refund" ? target.id : null, target.kind === "obligation" ? target.id : null, action, ref, actor, clientKey]);

/** What the webhook or recovery passes once Stripe answers for an attempt. */
export function answer(db, f, load, attempt, status, { refundId = `re_test_${code()}`, ...wrong } = {}) {
  const facts = { account: load.account, livemode: false, intent: load.intent, currency: "mxn", ...wrong };
  return value(db, `select saldo_record_attempt_v1($1, $2, $3, $4, $5, $6, $7, $8, coalesce($9::bigint,
      (select amount_cents from saldo_refund_attempts where id = $2))) as value`,
  [f.tenant, attempt, refundId, status, facts.account, facts.livemode, facts.intent, facts.currency, wrong.amount ?? null]);
}

export const count = (db, sql, args) => value(db, `select count(*)::int as value from ${sql}`, args);

/** The drawer as the close reads it, in pesos. */
export async function drawer(db, tenant, shift) {
  const t = await value(db, "select cash_shift_totals($1, $2, clock_timestamp()) as value", [tenant, shift]);
  return { sales: Number(t.cashSales), loads: Number(t.saldoLoads), refunds: Number(t.saldoRefunds), expected: Number(t.expected) };
}
