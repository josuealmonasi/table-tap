// ============================================================================
// Paying with saldo: every balance payment took its money once (schema.sql,
// "Saldo, PR 4 of 6").
//
// A saldo payment and the debit that names it are two records of one fact. So:
// every payment with method 'saldo' has exactly one spend entry naming it, of
// its restaurant and amount; every spend entry that names a payment names one
// that exists and is a saldo payment; a saldo payment is in pesos and carries
// no tip, processor, drawer or customer account; and a settled quote says the
// same as the payments it wrote: its balance part, and its whole total.
// ============================================================================
const cents = amount => Math.round(Number(amount) * 100);

/** Read every source before reporting success: a failed page is never an empty table. */
export async function checkSaldoSpend(db, all, { ok, bad }) {
  try {
    const read = async (table, fields, scope = q => q) => {
      const { data, error } = await all(() => scope(db.from(table).select(fields)));
      if (error || !Array.isArray(data)) throw new Error(`${table}: ${error?.message ?? "missing rows"}`);
      return data;
    };
    const payments = await read("payments",
      "id, restaurant_id, amount, tip, method, currency, stripe_payment_intent, terminal_ref, cash_shift_id, account_id, client_ref");
    const entries = (await read("saldo_entries", "id, restaurant_id, kind, amount_cents, source_type, source_ref"))
      .filter(e => e.kind === "spend" && e.source_type === "payment");
    const quotes = (await read("saldo_quotes", "id, restaurant_id, status, saldo_cents, total_cents"))
      .filter(q => q.status === "settled");

    const bySaldo = payments.filter(p => p.method === "saldo");
    const paymentById = new Map(payments.map(p => [p.id, p]));
    const debits = new Map();
    for (const e of entries) debits.set(e.source_ref, [...(debits.get(e.source_ref) ?? []), e]);
    const unmatched = bySaldo.filter(p => {
      const own = debits.get(p.id) ?? [];
      return own.length !== 1 || own[0].restaurant_id !== p.restaurant_id || Number(own[0].amount_cents) !== cents(p.amount);
    });
    const orphans = entries.filter(e => paymentById.get(e.source_ref)?.method !== "saldo");
    const misshapen = bySaldo.filter(p => p.currency !== "MXN" || Number(p.tip) !== 0 || p.stripe_payment_intent
      || p.terminal_ref || p.cash_shift_id || p.account_id);
    // Each payment of a quote is named `saldo:<quote>:<n>`.
    const written = new Map();
    for (const p of payments) {
      const quote = /^saldo:([0-9a-f-]{36}):\d+$/.exec(p.client_ref ?? "")?.[1];
      if (quote) written.set(quote, [...(written.get(quote) ?? []), p]);
    }
    const uneven = quotes.filter(q => {
      const own = written.get(q.id) ?? [];
      const sum = rows => rows.reduce((total, p) => total + cents(p.amount), 0);
      return own.some(p => p.restaurant_id !== q.restaurant_id) || sum(own) !== Number(q.total_cents)
        || sum(own.filter(p => p.method === "saldo")) !== Number(q.saldo_cents);
    });
    const settled = new Set(quotes.map(q => q.id));
    const unquoted = [...written.keys()].filter(id => !settled.has(id));

    const short = ids => ids.slice(0, 3).map(id => String(id).slice(0, 8)).join(", ");
    unmatched.length === 0
      ? ok(`every saldo payment has exactly one debit of its amount (${bySaldo.length} checked)`)
      : bad(`${unmatched.length} saldo payment(s) without exactly one matching debit: ${short(unmatched.map(p => p.id))}`);
    orphans.length === 0
      ? ok(`every saldo debit for a sale names its saldo payment (${entries.length} checked)`)
      : bad(`${orphans.length} saldo debit(s) whose payment is missing or of another tender: ${short(orphans.map(e => e.id))}`);
    misshapen.length === 0
      ? ok("every saldo payment is in pesos, with no tip, processor, voucher, drawer or account")
      : bad(`${misshapen.length} saldo payment(s) carrying another tender's facts: ${short(misshapen.map(p => p.id))}`);
    uneven.length === 0 && unquoted.length === 0
      ? ok(`every settled saldo quote adds up to the payments it wrote (${quotes.length} checked)`)
      : bad(`${uneven.length + unquoted.length} saldo quote(s) that disagree with their payments: ${short([...uneven.map(q => q.id), ...unquoted])}`);
  } catch (error) {
    bad(`cannot audit saldo spending: ${error.message}`);
  }
}
