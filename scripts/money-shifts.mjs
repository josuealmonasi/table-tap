import { DRAWER_ERA, cents, time } from "./money-drawer-values.mjs";

/** Rebuild the signed close without calling cash_shift_totals or close_cash_shift. */
export function checkClosedShifts(rows, { ok, bad, info }) {
  const closed = rows.cash_shifts.filter(s => s.closed_at != null);
  const shifts = closed.filter(s => time(s.closed_at) >= time(DRAWER_ERA));
  info(`    –        closed cash shifts: ${closed.length - shifts.length} skipped before ${DRAWER_ERA}`);
  let failures = 0;
  const fail = message => { failures++; bad(message); };
  for (const s of shifts) {
    const mine = r => r.restaurant_id === s.restaurant_id && r.currency === s.currency;
    const inside = at => time(at) >= time(s.opened_at) && time(at) <= time(s.closed_at);
    // A receipt bound to its collecting shift counts there and nowhere else,
    // whatever its time (bl39 finding 2); an unbound one by its time.
    const receipts = rows.payments.filter(p => mine(p) && p.method === "cash" && p.actor_email
      && (p.cash_shift_id ? p.cash_shift_id === s.id : inside(p.created_at))
      && time(p.recorded_at ?? p.created_at) <= time(s.closed_at));
    const returns = rows.refund_operations.filter(r => mine(r) && r.source === "cash"
      && r.status === "succeeded" && r.payout_actor && inside(r.completed_at));
    const withdrawals = rows.cash_movements.filter(m => mine(m) && m.shift_id === s.id
      && m.kind === "withdrawal" && (m.status ?? "approved") === "approved" && time(m.created_at) <= time(s.closed_at));
    // Held receipts resolved without a sale whose cash stayed in this drawer.
    const unclassified = rows.held_cash_receipts.filter(c => mine(c) && c.shift_id === s.id
      && inside(c.recognized_at));
    // Saldo top-ups paid in cash into this drawer: money in, never a sale.
    const saldoLoads = (rows.saldo_fundings ?? []).filter(f => f.restaurant_id === s.restaurant_id
      && f.cash_shift_id === s.id && f.rail === "cash" && f.status === "credited" && time(f.credited_at) <= time(s.closed_at))
      .reduce((n, f) => n + Number(f.amount_cents), 0);
    // Saldo cash handed back out of this drawer (PR 5b): not a sale's return.
    const saldoRefunds = (rows.saldo_refund_payouts ?? []).filter(p => p.restaurant_id === s.restaurant_id
      && p.cash_shift_id === s.id && p.method === "cash" && time(p.paid_at) <= time(s.closed_at))
      .reduce((n, p) => n + Number(p.amount_cents), 0);
    let oldReturns = 0;
    for (const l of rows.user_logs) {
      if (l.restaurant_id !== s.restaurant_id || l.action !== "refunded" || !inside(l.created_at)
        || rows.refund_operations.some(r => r.restaurant_id === s.restaurant_id && r.historical_log_id === l.id)) continue;
      const field = name => new RegExp(`(?:^| )${name}=([^ ]+)`).exec(l.detail ?? "")?.[1];
      if (field("method") !== "cash" || !field("collector")) continue;
      const orders = rows.orders.filter(o => o.restaurant_id === s.restaurant_id && o.id.slice(0, 8) === field("order"));
      const currency = field("currency") ?? (orders.length === 1 ? orders[0].currency : s.currency);
      const amount = /(?:^| )amount=([0-9]+(?:[.][0-9]+)?)(?: |$)/.exec(l.detail ?? "")?.[1];
      if (currency === s.currency && amount != null) oldReturns += cents(amount);
    }
    const sum = records => records.reduce((n, r) => n + cents(r.amount), 0);
    const expected = cents(s.opening_amount) + sum(receipts) + sum(unclassified) + saldoLoads - saldoRefunds - sum(returns) - oldReturns - sum(withdrawals);
    if (!s.currency || !Number.isFinite(expected) || cents(s.expected_cash) !== expected) {
      fail(`shift ${s.id} expected cash ${s.expected_cash} disagrees with ledger ${(expected / 100).toFixed(2)} ${s.currency}`);
    }
    if (cents(s.difference) !== cents(s.counted_cash) - expected) fail(`shift ${s.id} counted difference disagrees with its signed expected cash`);
  }
  if (!failures) ok(`closed cash shifts reconcile (${shifts.length} checked)`);
}
