// ============================================================================
// Money Stripe pulled back from a top-up (schema.sql, "Saldo, PR 5c").
//
// A disputed or dashboard-refunded top-up splits its amount between what was
// left on that top-up (frozen while a dispute is open, debited once final) and
// a shortfall the restaurant bears. So: every clawback's parts add to its
// amount; its journal entries net to what it says it debited, all on its own
// top-up's lot; nothing open has debited anything; no lot has more frozen than
// it holds; a Stripe refund is counted once, as ours or as the dashboard's;
// and every dispute of a top-up that took money has its clawback.
// ============================================================================

/** Read every source before reporting success: a failed page is never an empty table. */
export async function checkSaldoClawbacks(db, all, { ok, bad }) {
  try {
    const read = async (table, fields) => {
      const { data, error } = await all(() => db.from(table).select(fields));
      if (error || !Array.isArray(data)) throw new Error(`${table}: ${error?.message ?? "missing rows"}`);
      return data;
    };
    const clawbacks = await read("saldo_clawbacks",
      "id, restaurant_id, account_id, funding_id, lot_id, source, dispute_id, stripe_refund_id, amount_cents, status, frozen_cents, debited_cents, shortfall_cents");
    const entries = (await read("saldo_entries", "id, account_id, kind, amount_cents, source_type, source_ref"))
      .filter(e => e.kind === "clawback" || e.kind === "clawback_reversal" || e.source_type === "saldo_clawback");
    const lots = await read("saldo_lots", "id, account_id, entry_id, kind, amount_cents");
    const draws = await read("saldo_lot_draws", "id, entry_id, lot_id, amount_cents");
    const returned = await read("saldo_lot_returns", "id, entry_id, draw_id, lot_id, amount_cents");
    const fundings = await read("saldo_fundings", "id, account_id, status, entry_id, stripe_account_id, livemode, stripe_payment_intent");
    const attempts = await read("saldo_refund_attempts", "id, stripe_refund_id");
    const obligations = await read("saldo_refund_obligations", "id, stripe_refund_id");
    const disputes = await read("stripe_disputes", "id, stripe_account_id, livemode, stripe_payment_intent");
    const movements = await read("stripe_dispute_movements", "id, dispute_id, currency, amount_minor");

    const byId = rows => new Map(rows.map(r => [r.id, r]));
    const total = (rows, field = "amount_cents") => rows.reduce((n, r) => n + Number(r[field]), 0);
    const group = (rows, key) => {
      const map = new Map();
      for (const r of rows) map.set(key(r), [...(map.get(key(r)) ?? []), r]);
      return map;
    };
    const lotById = byId(lots), fundingById = byId(fundings), clawbackById = byId(clawbacks), drawById = byId(draws);
    const drawsByEntry = group(draws, d => d.entry_id), returnsByEntry = group(returned, r => r.entry_id);
    const clawbackOf = e => String(e.source_ref).split(":")[0];
    const entriesByClawback = group(entries, clawbackOf);

    const uneven = clawbacks.filter(c => {
      const frozen = Number(c.frozen_cents), debited = Number(c.debited_cents), short = Number(c.shortfall_cents);
      const lot = lotById.get(c.lot_id), funding = fundingById.get(c.funding_id);
      if (!funding || funding.account_id !== c.account_id) return true;
      if (c.status !== "applied" && debited !== 0) return true;
      if (c.status !== "open" && c.status !== "review" && frozen !== 0) return true;
      // Never credited: there was no balance to take anything from.
      if (!lot) return c.lot_id !== null || funding.status === "credited" || frozen + debited + short !== 0;
      return lot.kind !== "paid" || lot.entry_id !== funding.entry_id
        || frozen + debited + short !== (c.status === "released" ? 0 : Number(c.amount_cents));
    });
    const entryById = byId(entries);
    const misdebited = clawbacks.filter(c => {
      const own = entriesByClawback.get(c.id) ?? [];
      return total(own.filter(e => e.kind === "clawback")) - total(own.filter(e => e.kind === "clawback_reversal")) !== Number(c.debited_cents)
        || own.some(e => {
          const rows = (e.kind === "clawback" ? drawsByEntry : returnsByEntry).get(e.id) ?? [];
          return e.account_id !== c.account_id || total(rows) !== Number(e.amount_cents) || rows.some(r => r.lot_id !== c.lot_id)
            // What is put back is what this same clawback took.
            || (e.kind === "clawback_reversal" && rows.some(r =>
              clawbackOf(entryById.get(drawById.get(r.draw_id)?.entry_id) ?? { source_ref: "" }) !== c.id));
        });
    });
    const orphans = entries.filter(e => !clawbackById.has(clawbackOf(e)) || e.source_type !== "saldo_clawback");
    const drawnByLot = group(draws, d => d.lot_id), backByLot = group(returned, r => r.lot_id);
    const overfrozen = [...group(clawbacks.filter(c => Number(c.frozen_cents) > 0), c => c.lot_id)].filter(([id, rows]) =>
      total(rows, "frozen_cents") > Number(lotById.get(id)?.amount_cents ?? 0) - total(drawnByLot.get(id) ?? []) + total(backByLot.get(id) ?? []));

    const ours = new Set([...attempts, ...obligations].map(r => r.stripe_refund_id).filter(Boolean));
    const keys = clawbacks.map(c => c.stripe_refund_id ?? c.dispute_id);
    const twice = clawbacks.filter((c, i) => ours.has(c.stripe_refund_id) || keys.indexOf(keys[i]) !== i);

    const charge = r => `${r.stripe_account_id}:${r.livemode}:${r.stripe_payment_intent}`;
    const topUps = new Set(fundings.filter(f => f.stripe_payment_intent).map(charge));
    const applied = new Set(clawbacks.map(c => c.dispute_id).filter(Boolean));
    const net = new Map();
    for (const m of movements) {
      const key = `${m.dispute_id}:${m.currency}`;
      net.set(key, (net.get(key) ?? 0) + Number(m.amount_minor));
    }
    const out = new Set([...net].filter(([, cents]) => cents < 0).map(([key]) => key.split(":")[0]));
    const missed = disputes.filter(d => topUps.has(charge(d)) && out.has(d.id) && !applied.has(d.id));

    const short = rows => rows.slice(0, 3).map(r => String(r?.id ?? r).slice(0, 8)).join(", ");
    uneven.length === 0
      ? ok(`every amount Stripe pulled back from a top-up is frozen, debited or short, and adds up (${clawbacks.length} checked)`)
      : bad(`${uneven.length} saldo clawback(s) whose parts do not add to their amount: ${short(uneven)}`);
    misdebited.length + orphans.length === 0
      ? ok(`every saldo clawback debited its own top-up for exactly what it says (${entries.length} entr(ies))`)
      : bad(`${misdebited.length} saldo clawback(s) that do not match their debits, ${orphans.length} debit(s) without one: ${short([...misdebited, ...orphans])}`);
    overfrozen.length === 0
      ? ok("no top-up has more frozen than is left of it")
      : bad(`${overfrozen.length} top-up(s) with more frozen than they hold: ${short(overfrozen.map(([id]) => id))}`);
    twice.length === 0
      ? ok("no Stripe refund or dispute took the same saldo twice")
      : bad(`${twice.length} Stripe refund(s) or dispute(s) counted twice against saldo: ${short(twice)}`);
    missed.length === 0
      ? ok("every dispute that took a top-up's money is on its balance")
      : bad(`${missed.length} dispute(s) of a top-up that took money and froze nothing: ${short(missed)}`);
  } catch (error) {
    bad(`cannot audit saldo clawbacks: ${error.message}`);
  }
}
