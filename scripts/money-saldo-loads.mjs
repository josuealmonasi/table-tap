// ============================================================================
// Saldo loads: every credit has the money behind it (schema.sql, "Saldo, PR 3
// of 6").
//
// A load entry and a credited funding are two records of one fact. So: every
// load entry names exactly one credited funding as its source, of its own
// amount, account and reservation; every credited funding points back at that
// entry and carries its rail's evidence (an online load its Stripe session and
// intent, a cash load its shift, a terminal load its voucher); a cash load sits
// inside its shift's open window, in an MXN drawer; a funding owed back has
// exactly one refund obligation of its amount and credited nothing; and a
// pending or cancelled funding's reservation says the same.
// ============================================================================

/** Read every source before reporting success: a failed page is never an empty table. */
export async function checkSaldoLoads(db, all, { ok, bad }) {
  try {
    const read = async (table, fields) => {
      const { data, error } = await all(() => db.from(table).select(fields));
      if (error || !Array.isArray(data)) throw new Error(`${table}: ${error?.message ?? "missing rows"}`);
      return data;
    };
    const entries = (await read("saldo_entries", "id, account_id, kind, amount_cents, source_type, source_ref, reservation_id"))
      .filter(e => e.kind === "load");
    const fundings = await read("saldo_fundings",
      "id, account_id, reservation_id, rail, amount_cents, status, source_ref, stripe_payment_intent, cash_shift_id, entry_id, credited_at");
    const obligations = await read("saldo_refund_obligations", "id, funding_id, amount_cents");
    const reservations = await read("saldo_load_reservations", "id, status");
    const shifts = await read("cash_shifts", "id, currency, opened_at, closed_at");

    const fundingById = new Map(fundings.map(f => [f.id, f]));
    const entryById = new Map(entries.map(e => [e.id, e]));
    const shiftById = new Map(shifts.map(s => [s.id, s]));
    const reservationById = new Map(reservations.map(r => [r.id, r]));
    const owedBy = new Map();
    for (const o of obligations) owedBy.set(o.funding_id, [...(owedBy.get(o.funding_id) ?? []), o]);

    const unbacked = entries.filter(e => {
      const f = e.source_type === "saldo_funding" ? fundingById.get(e.source_ref) : null;
      return !f || f.status !== "credited" || f.entry_id !== e.id || Number(f.amount_cents) !== Number(e.amount_cents)
        || f.account_id !== e.account_id || f.reservation_id !== e.reservation_id;
    });
    const credited = fundings.filter(f => f.status === "credited");
    const noEvidence = credited.filter(f => !entryById.has(f.entry_id)
      || (f.rail === "stripe_checkout" && !(String(f.source_ref).startsWith("cs_") && String(f.stripe_payment_intent).startsWith("pi_")))
      || (f.rail === "terminal" && !f.source_ref) || (f.rail === "cash" && !f.cash_shift_id));
    const outsideShift = credited.filter(f => {
      if (f.rail !== "cash") return false;
      const s = shiftById.get(f.cash_shift_id);
      const at = new Date(f.credited_at).getTime();
      return !s || s.currency !== "MXN" || at < new Date(s.opened_at).getTime() - 1000
        || (s.closed_at && at > new Date(s.closed_at).getTime() + 1000);
    });
    const owed = fundings.filter(f => f.status === "refund_due");
    const misowed = [
      ...owed.filter(f => (owedBy.get(f.id) ?? []).length !== 1 || Number(owedBy.get(f.id)[0].amount_cents) !== Number(f.amount_cents) || f.entry_id),
      ...obligations.filter(o => fundingById.get(o.funding_id)?.status !== "refund_due"),
    ];
    const expected = { pending: "pending", credited: "posted", cancelled: "cancelled", refund_due: "cancelled" };
    const strayReservation = fundings.filter(f => reservationById.get(f.reservation_id)?.status !== expected[f.status]);

    const short = ids => ids.slice(0, 3).map(id => String(id).slice(0, 8)).join(", ");
    unbacked.length === 0
      ? ok(`every saldo load credit has one credited funding of its amount behind it (${entries.length} checked)`)
      : bad(`${unbacked.length} saldo load(s) with no matching funding receipt: ${short(unbacked.map(e => e.id))}`);
    noEvidence.length === 0
      ? ok(`every credited saldo funding has its entry and its rail's evidence (${credited.length} checked)`)
      : bad(`${noEvidence.length} credited saldo funding(s) missing their entry or evidence: ${short(noEvidence.map(f => f.id))}`);
    outsideShift.length === 0
      ? ok("every saldo cash load sits in an MXN shift that was open when it was taken")
      : bad(`${outsideShift.length} saldo cash load(s) outside their shift: ${short(outsideShift.map(f => f.id))}`);
    misowed.length === 0
      ? ok(`every captured load owed back has exactly one refund obligation (${owed.length} checked)`)
      : bad(`${misowed.length} saldo refund obligation(s) that do not match their funding: ${short(misowed.map(r => r.id))}`);
    strayReservation.length === 0
      ? ok("every saldo funding's reservation agrees with it")
      : bad(`${strayReservation.length} saldo funding(s) whose reservation disagrees: ${short(strayReservation.map(f => f.id))}`);
  } catch (error) {
    bad(`cannot audit saldo loads: ${error.message}`);
  }
}
