// ============================================================================
// Giving a top-up back, and settling a failed refund (schema.sql, "Saldo, PR 5b").
//
// A refund, its debit and its draw are three records of one fact: every refund
// has one 'refund' entry of its amount, with one draw, on the paid lot its own
// credited top-up opened; and no top-up gives back more than it brought in.
// What paid it is told once: a refund, or a captured load owed back, is settled
// by exactly one of a Stripe attempt or a person's payout, never by both, and
// one that is open or failed by neither.
// ============================================================================

/** Read every source before reporting success: a failed page is never an empty table. */
export async function checkSaldoRefunds(db, all, { ok, bad }) {
  try {
    const read = async (table, fields) => {
      const { data, error } = await all(() => db.from(table).select(fields));
      if (error || !Array.isArray(data)) throw new Error(`${table}: ${error?.message ?? "missing rows"}`);
      return data;
    };
    const refunds = await read("saldo_refunds", "id, restaurant_id, account_id, funding_id, lot_id, entry_id, rail, amount_cents, status");
    const attempts = await read("saldo_refund_attempts",
      "id, restaurant_id, refund_id, obligation_id, attempt_no, funding_id, amount_cents, status, stripe_account_id, livemode, stripe_payment_intent, stripe_refund_id");
    const payouts = await read("saldo_refund_payouts",
      "id, restaurant_id, refund_id, obligation_id, method, amount_cents, cash_shift_id, terminal_ref, paid_at");
    const obligations = await read("saldo_refund_obligations", "id, restaurant_id, funding_id, amount_cents, status, stripe_refund_id");
    const entries = (await read("saldo_entries", "id, restaurant_id, account_id, kind, amount_cents, source_type, source_ref"))
      .filter(e => e.kind === "refund");
    const lots = await read("saldo_lots", "id, entry_id, kind");
    const draws = await read("saldo_lot_draws", "id, entry_id, lot_id, amount_cents");
    const fundings = await read("saldo_fundings",
      "id, restaurant_id, account_id, rail, status, entry_id, amount_cents, stripe_account_id, livemode, stripe_payment_intent");
    const shifts = await read("cash_shifts", "id, restaurant_id, currency, opened_at, closed_at");

    const byId = rows => new Map(rows.map(r => [r.id, r]));
    const group = (rows, key) => {
      const map = new Map();
      for (const r of rows) if (r[key]) map.set(r[key], [...(map.get(r[key]) ?? []), r]);
      return map;
    };
    const same = (a, b) => Number(a) === Number(b);
    const entryById = byId(entries), lotById = byId(lots), fundingById = byId(fundings), shiftById = byId(shifts);
    const refundByEntry = new Map(refunds.map(r => [r.entry_id, r]));
    const drawsByEntry = group(draws, "entry_id");

    const unmatched = refunds.filter(r => {
      const e = entryById.get(r.entry_id), l = lotById.get(r.lot_id), f = fundingById.get(r.funding_id);
      const own = drawsByEntry.get(r.entry_id) ?? [];
      return !e || e.source_type !== "saldo_refund" || e.source_ref !== r.id || e.account_id !== r.account_id
        || !same(e.amount_cents, r.amount_cents) || own.length !== 1 || own[0].lot_id !== r.lot_id || !same(own[0].amount_cents, r.amount_cents)
        || f?.status !== "credited" || f.account_id !== r.account_id || f.restaurant_id !== r.restaurant_id || f.rail !== r.rail
        || l?.kind !== "paid" || l.entry_id !== f.entry_id;
    });
    const orphans = entries.filter(e => !refundByEntry.has(e.id));
    const over = [...group(refunds, "funding_id")].filter(([id, rows]) =>
      rows.reduce((n, r) => n + Number(r.amount_cents), 0) > Number(fundingById.get(id)?.amount_cents ?? 0));

    // What settled each case: its attempts that succeeded, its payouts, and an obligation's own first try.
    const unsettled = (rows, key) => {
      const tried = group(attempts, key), paid = group(payouts, key);
      return rows.filter(c => {
        const own = tried.get(c.id) ?? [], hand = paid.get(c.id) ?? [];
        const open = own.filter(a => a.status === "pending").length;
        const sent = own.filter(a => a.status === "succeeded").length;
        const first = key === "obligation_id" && c.status === "refunded" && own.length + hand.length === 0 ? 1 : 0;
        const numbers = own.map(a => Number(a.attempt_no)).sort((a, b) => a - b);
        const from = key === "obligation_id" ? 2 : 1;
        const settled = c.status === "succeeded" || c.status === "refunded";
        const expectOpen = c.status === "pending" || c.status === "retrying" ? 1 : 0;
        return sent + hand.length + first !== (settled ? 1 : 0) || open !== expectOpen
          || numbers.some((n, i) => n !== i + from)
          || [...own, ...hand].some(x => !same(x.amount_cents, c.amount_cents) || x.restaurant_id !== c.restaurant_id)
          || (key === "refund_id" && c.rail !== "stripe_checkout" && (own.length > 0 || hand[0]?.method !== c.rail));
      });
    };
    const refundById = byId(refunds), obligationById = byId(obligations);
    const homeless = [...attempts, ...payouts].filter(x =>
      Boolean(refundById.get(x.refund_id)) === Boolean(obligationById.get(x.obligation_id)));
    const misadded = [...unsettled(refunds, "refund_id"), ...unsettled(obligations, "obligation_id"), ...homeless];

    const misrouted = attempts.filter(a => {
      const f = fundingById.get(a.funding_id);
      const c = refundById.get(a.refund_id) ?? obligationById.get(a.obligation_id);
      return !f || c?.funding_id !== f.id || f.stripe_account_id !== a.stripe_account_id || f.livemode !== a.livemode
        || f.stripe_payment_intent !== a.stripe_payment_intent || (a.status !== "pending" && !a.stripe_refund_id);
    });
    const stripeIds = [...attempts, ...obligations].map(x => x.stripe_refund_id).filter(Boolean);
    const reused = stripeIds.filter((id, i) => stripeIds.indexOf(id) !== i);
    const references = payouts.filter(p => p.method === "terminal").map(p => `${p.restaurant_id}:${p.terminal_ref}`);
    const badPayouts = payouts.filter(p => {
      if (p.method === "terminal") return !p.terminal_ref || references.filter(r => r === `${p.restaurant_id}:${p.terminal_ref}`).length > 1;
      const s = shiftById.get(p.cash_shift_id);
      const at = new Date(p.paid_at).getTime();
      return !s || s.restaurant_id !== p.restaurant_id || s.currency !== "MXN" || at < new Date(s.opened_at).getTime() - 1000
        || (s.closed_at && at > new Date(s.closed_at).getTime() + 1000);
    });

    const short = rows => rows.slice(0, 3).map(r => String(r?.id ?? r).slice(0, 8)).join(", ");
    unmatched.length + orphans.length === 0
      ? ok(`every refunded top-up is one debit and one draw on its own lot (${refunds.length} checked)`)
      : bad(`${unmatched.length} saldo refund(s) that do not match their debit, ${orphans.length} debit(s) without a refund: `
        + short([...unmatched, ...orphans]));
    over.length === 0
      ? ok("no top-up gave back more than it brought in")
      : bad(`${over.length} top-up(s) refunded for more than they brought in: ${short(over.map(([id]) => id))}`);
    misadded.length === 0
      ? ok(`every saldo refund is settled once, by Stripe or by hand (${refunds.length + obligations.length} checked)`)
      : bad(`${misadded.length} saldo refund(s) whose attempts and payouts do not add up: ${short(misadded)}`);
    misrouted.length + reused.length === 0
      ? ok(`every saldo refund attempt names its top-up's own charge (${attempts.length} checked)`)
      : bad(`${misrouted.length} attempt(s) on another charge, ${reused.length} Stripe refund(s) counted twice: ${short([...misrouted, ...reused])}`);
    badPayouts.length === 0
      ? ok(`every saldo refund paid by hand has its shift or its own terminal reference (${payouts.length} checked)`)
      : bad(`${badPayouts.length} saldo refund(s) paid by hand without their evidence: ${short(badPayouts)}`);
  } catch (error) {
    bad(`cannot audit saldo refunds: ${error.message}`);
  }
}
