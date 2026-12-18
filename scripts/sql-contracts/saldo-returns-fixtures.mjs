import { randomUUID } from "node:crypto";
import { actor, row, value } from "./fixtures.mjs";

// Saldo, PR 5a: what the return cases share. `f` is a wallet (saldo-spend.mjs):
// its tenant and its card, whose account holds the balance.

export const cancel = (db, f, id) =>
  value(db, "select prepare_order_refund($1, $2, $3, '[]', true, null, null, null) as value", [f.tenant, id, actor]);

export const complete = (db, id) => db.query("update orders set status = 'completed' where id = $1", [id]);

/** Return `cents` of a completed order, sending the figures a manager would have on screen. */
export async function giveBack(db, f, id, cents, { ref = randomUUID(), reason = "Contract return", shown = null } = {}) {
  const seen = shown ?? await row(db, `select round(total * 100)::int as total, round(tip * 100)::int as tip,
    round(coalesce(service_fee, 0) * 100)::int as service from orders where id = $1`, [id]);
  return value(db, "select return_on_order_v1($1, $2, $3, $4, $5, null, $6, $7, $8, $9) as value",
    [f.tenant, id, cents, actor, reason, ref, seen.total, seen.tip, seen.service]);
}

/** One tender's operations on one order, oldest first: centavos, their tip and their state. */
export const operations = async (db, id) => (await db.query(`select o.source, round(o.amount * 100)::int as cents,
    round(o.tip * 100)::int as tip, o.status
  from refund_operations o join order_adjustments a on a.id = o.adjustment_id
  where a.order_id = $1 order by a.created_at, a.id, o.source desc`, [id])).rows;

/** What one return sent to each source, in centavos. */
export const shares = result => Object.fromEntries(result.operations.map(o => [o.source, Math.round(Number(o.amount) * 100)]));

/** What every lot still holds, in the order they opened. */
export const lots = async (db, f) => (await db.query(`select l.kind, (l.amount_cents
    - coalesce((select sum(d.amount_cents) from saldo_lot_draws d where d.lot_id = l.id), 0)
    + coalesce((select sum(b.amount_cents) from saldo_lot_returns b where b.lot_id = l.id), 0))::int as cents
  from saldo_lots l where l.account_id = $1 order by l.created_at, l.id`, [f.card.id])).rows.map(l => [l.kind, l.cents]);

/** The return entries of the account, oldest first. */
export const credits = async (db, f) => (await db.query(`select amount_cents::int as cents, paid_delta_cents::int as paid,
    bonus_delta_cents::int as bonus from saldo_entries where account_id = $1 and kind = 'return' order by created_at, id`,
[f.card.id])).rows;
