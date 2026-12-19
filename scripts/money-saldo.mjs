// ============================================================================
// Saldo: the journal is the balance, and the lots say the same thing.
//
// Every saldo credit opens one funding lot of its own amount and kind (a load
// a paid lot, a bonus a bonus lot); every spend draws from lots exactly its
// own amount, split between paid and bonus as its entry says; a refunded top-up
// (PR 5b, money-saldo-refunds.mjs) draws its amount too; a returned sale
// (PR 5a) puts back on those lots what it gives back. So for every
// account: paid entries sum to what is left in its paid lots, bonus entries to
// what is left in its bonus lots, no lot is overdrawn, no balance is negative,
// and active holds plus what disputes froze (PR 5c) never exceed the balance (schema.sql, "Saldo, PR 2 of 6").
// What each return gave back: money-saldo-returns.mjs.
// ============================================================================

/** Read every source before reporting success: a failed page is never an empty table. */
export async function checkSaldo(db, all, { ok, bad }) {
  try {
    const read = async (table, fields) => {
      const { data, error } = await all(() => db.from(table).select(fields));
      if (error || !Array.isArray(data)) throw new Error(`${table}: ${error?.message ?? "missing rows"}`);
      return data;
    };
    const entries = await read("saldo_entries", "id, account_id, kind, amount_cents, delta_cents, paid_delta_cents, bonus_delta_cents");
    const lots = await read("saldo_lots", "id, account_id, entry_id, kind, amount_cents");
    const draws = await read("saldo_lot_draws", "id, account_id, entry_id, lot_id, amount_cents");
    const returned = await read("saldo_lot_returns", "id, lot_id, amount_cents");
    const holds = await read("saldo_holds", "id, account_id, amount_cents, status, expires_at");

    const clawbacks = await read("saldo_clawbacks", "id, account_id, frozen_cents");

    const add = (map, k, n) => map.set(k, (map.get(k) ?? 0) + Number(n));
    const drawnByLot = new Map();
    const drawnByEntry = new Map();
    for (const d of draws) { add(drawnByLot, d.lot_id, d.amount_cents); add(drawnByEntry, d.entry_id, d.amount_cents); }
    // Net of what returned sales put back, in integer centavos.
    for (const b of returned) add(drawnByLot, b.lot_id, -Number(b.amount_cents));
    const lotByEntry = new Map(lots.map(l => [l.entry_id, l]));

    const journal = new Map();
    const left = new Map();
    for (const e of entries) {
      const j = journal.get(e.account_id) ?? { paid: 0, bonus: 0 };
      j.paid += Number(e.paid_delta_cents);
      j.bonus += Number(e.bonus_delta_cents);
      journal.set(e.account_id, j);
    }
    for (const l of lots) {
      const kinds = left.get(l.account_id) ?? { paid: 0, bonus: 0 };
      kinds[l.kind] += Number(l.amount_cents) - (drawnByLot.get(l.id) ?? 0);
      left.set(l.account_id, kinds);
    }

    const credits = entries.filter(e => e.kind === "load" || e.kind === "bonus");
    const unfunded = credits.filter(e => {
      const lot = lotByEntry.get(e.id);
      return !lot || Number(lot.amount_cents) !== Number(e.amount_cents) || lot.kind !== (e.kind === "load" ? "paid" : "bonus");
    });
    const misdrawn = entries.filter(e => ["spend", "refund", "clawback"].includes(e.kind) && (drawnByEntry.get(e.id) ?? 0) !== Number(e.amount_cents));
    // Nor may a lot hold more than it was opened with.
    const overdrawn = lots.filter(l => (drawnByLot.get(l.id) ?? 0) > Number(l.amount_cents) || (drawnByLot.get(l.id) ?? 0) < 0);
    const accounts = new Set([...journal.keys(), ...left.keys()]);
    const disagree = [...accounts].filter(a => {
      const j = journal.get(a) ?? { paid: 0, bonus: 0 };
      const l = left.get(a) ?? { paid: 0, bonus: 0 };
      return j.paid !== l.paid || j.bonus !== l.bonus || j.paid < 0 || j.bonus < 0;
    });
    const now = Date.now();
    const held = new Map();
    for (const h of holds) {
      if (h.status === "active" && new Date(h.expires_at).getTime() > now) add(held, h.account_id, h.amount_cents);
    }
    for (const c of clawbacks) if (Number(c.frozen_cents) > 0) add(held, c.account_id, c.frozen_cents);
    const overheld = [...held].filter(([a, cents]) => {
      const j = journal.get(a) ?? { paid: 0, bonus: 0 };
      return cents > j.paid + j.bonus;
    });

    const short = ids => ids.slice(0, 3).map(id => String(id).slice(0, 8)).join(", ");
    unfunded.length === 0
      ? ok(`every saldo credit opened its own lot of its amount and kind (${credits.length} checked)`)
      : bad(`${unfunded.length} saldo credit(s) without their lot: ${short(unfunded.map(e => e.id))}`);
    misdrawn.length + overdrawn.length === 0
      ? ok(`every saldo spend and refund drew exactly its amount and no lot is overdrawn (${draws.length} draw(s))`)
      : bad(`${misdrawn.length} spend(s) or refund(s) drawing the wrong amount, ${overdrawn.length} overdrawn lot(s): `
        + short([...misdrawn.map(e => e.id), ...overdrawn.map(l => l.id)]));
    disagree.length === 0
      ? ok(`every saldo account's paid and bonus balance equals what its lots hold (${accounts.size} account(s))`)
      : bad(`${disagree.length} saldo account(s) whose journal and lots disagree or go negative: ${short(disagree)}`);
    overheld.length === 0
      ? ok("no saldo account has more held or frozen than its balance")
      : bad(`${overheld.length} saldo account(s) with active holds and disputed value above the balance: ${short(overheld.map(([a]) => a))}`);
  } catch (error) {
    bad(`cannot audit saldo: ${error.message}`);
  }
}
