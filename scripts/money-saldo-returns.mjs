// ============================================================================
// Giving back a sale paid with saldo (schema.sql, "Saldo, PR 5a").
//
// A refund of saldo money and the credit that puts it back on the balance are
// two records of one fact. So: every refund allocation of a saldo payment has
// exactly one 'return' entry of its amount, on the account that paid and
// naming that payment's own spend, inside a finished operation whose source is
// saldo; every 'return' entry names such an allocation; its lot rows give back
// exactly its amount, split between paid and bonus as it says, each to the lot
// its draw came from; and no draw and no sale ever had back more than it took.
// ============================================================================
const cents = amount => Math.round(Number(amount) * 100);

/** Read every source before reporting success: a failed page is never an empty table. */
export async function checkSaldoReturns(db, all, { ok, bad }) {
  try {
    const read = async (table, fields) => {
      const { data, error } = await all(() => db.from(table).select(fields));
      if (error || !Array.isArray(data)) throw new Error(`${table}: ${error?.message ?? "missing rows"}`);
      return data;
    };
    const payments = await read("payments", "id, restaurant_id, method");
    const coverage = await read("payment_allocations", "id, restaurant_id, payment_id");
    const operations = await read("refund_operations", "id, restaurant_id, source, status, completed_at");
    const refunds = await read("refund_allocations", "id, restaurant_id, operation_id, allocation_id, amount, tip");
    const entries = await read("saldo_entries",
      "id, restaurant_id, account_id, kind, amount_cents, paid_delta_cents, bonus_delta_cents, source_type, source_ref, spend_entry_id");
    const lots = await read("saldo_lots", "id, kind");
    const draws = await read("saldo_lot_draws", "id, entry_id, lot_id, amount_cents");
    const everyReturn = await read("saldo_lot_returns", "id, entry_id, draw_id, lot_id, amount_cents");
    // A failed dashboard refund or a dispute won late puts its own debit back
    // through the same rows: money-saldo-clawbacks.mjs checks those.
    const reversals = new Set(entries.filter(e => e.kind === "clawback_reversal").map(e => e.id));
    const returned = everyReturn.filter(r => !reversals.has(r.entry_id));

    const byId = rows => new Map(rows.map(r => [r.id, r]));
    const group = (rows, key) => {
      const map = new Map();
      for (const r of rows) map.set(r[key], [...(map.get(r[key]) ?? []), r]);
      return map;
    };
    const sum = rows => rows.reduce((total, r) => total + Number(r.amount_cents), 0);
    const paymentById = byId(payments), coverageById = byId(coverage), operationById = byId(operations);
    const entryById = byId(entries), lotById = byId(lots), drawById = byId(draws);
    const paidBy = r => paymentById.get(coverageById.get(r.allocation_id)?.payment_id);
    const credits = entries.filter(e => e.kind === "return");
    const creditsByRefund = group(credits, "source_ref");

    const ofSaldo = refunds.filter(r => paidBy(r)?.method === "saldo");
    const unmatched = ofSaldo.filter(r => {
      const own = creditsByRefund.get(r.id) ?? [];
      const operation = operationById.get(r.operation_id);
      const spend = entryById.get(own[0]?.spend_entry_id);
      return own.length !== 1 || own[0].source_type !== "refund_allocation" || own[0].restaurant_id !== r.restaurant_id
        || Number(own[0].amount_cents) !== cents(r.amount) || Number(r.tip) !== 0
        || operation?.source !== "saldo" || operation.status !== "succeeded" || !operation.completed_at
        || spend?.kind !== "spend" || spend.account_id !== own[0].account_id
        || spend.source_type !== "payment" || spend.source_ref !== paidBy(r).id;
    });
    const saldoRefunds = new Set(ofSaldo.map(r => r.id));
    const orphans = credits.filter(e => !saldoRefunds.has(e.source_ref));
    // Saldo money in a cash, terminal or Stripe return, or another tender's in a saldo one.
    const misrouted = refunds.filter(r => (operationById.get(r.operation_id)?.source === "saldo") !== (paidBy(r)?.method === "saldo"));

    const rowsByEntry = group(returned, "entry_id");
    const uneven = credits.filter(e => {
      const own = rowsByEntry.get(e.id) ?? [];
      const of = kind => sum(own.filter(b => lotById.get(b.lot_id)?.kind === kind));
      return sum(own) !== Number(e.amount_cents) || of("paid") !== Number(e.paid_delta_cents) || of("bonus") !== Number(e.bonus_delta_cents)
        || own.some(b => drawById.get(b.draw_id)?.entry_id !== e.spend_entry_id || drawById.get(b.draw_id)?.lot_id !== b.lot_id);
    });
    const overdrawn = [...group(returned, "draw_id")].filter(([id, rows]) => sum(rows) > Number(drawById.get(id)?.amount_cents ?? 0));
    const overspent = [...group(credits, "spend_entry_id")].filter(([id, rows]) => sum(rows) > Number(entryById.get(id)?.amount_cents ?? 0));

    const short = ids => ids.slice(0, 3).map(id => String(id).slice(0, 8)).join(", ");
    unmatched.length + orphans.length === 0
      ? ok(`every saldo return has exactly one credit on the balance that paid (${ofSaldo.length} checked)`)
      : bad(`${unmatched.length} saldo return(s) without their credit, ${orphans.length} credit(s) without their return: `
        + short([...unmatched.map(r => r.id), ...orphans.map(e => e.id)]));
    misrouted.length === 0
      ? ok("no saldo money is in a cash, terminal or Stripe return, nor the reverse")
      : bad(`${misrouted.length} return(s) of saldo money sent to another tender, or the reverse: ${short(misrouted.map(r => r.id))}`);
    uneven.length === 0
      ? ok(`every saldo credit went back to the lots its sale drew (${credits.length} checked)`)
      : bad(`${uneven.length} saldo credit(s) that do not match the lots their sale drew: ${short(uneven.map(e => e.id))}`);
    overdrawn.length + overspent.length === 0
      ? ok("no sale had back more saldo than it drew")
      : bad(`${overspent.length} sale(s) and ${overdrawn.length} draw(s) given back more saldo than they took: `
        + short([...overspent, ...overdrawn].map(([id]) => id)));
  } catch (error) {
    bad(`cannot audit saldo returns: ${error.message}`);
  }
}
