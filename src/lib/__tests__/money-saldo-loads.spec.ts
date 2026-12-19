import { describe, expect, it } from "vitest";
import { checkSaldoLoads } from "../../../scripts/money-saldo-loads.mjs";

type Rows = Record<string, Record<string, unknown>[]>;

async function audit(tables: Rows, failing?: string) {
  const said: { ok: string[]; bad: string[] } = { ok: [], bad: [] };
  const db = { from: (table: string) => ({ select: () => table }) };
  const all = async (build: () => string) => {
    const table = build();
    return table === failing ? { data: null, error: { message: "down" } } : { data: tables[table] ?? [], error: null };
  };
  await checkSaldoLoads(db, all, { ok: (w: string) => said.ok.push(w), bad: (w: string) => said.bad.push(w) });
  return said;
}

const books: Rows = {
  saldo_entries: [
    { id: "e1", account_id: "a", kind: "load", amount_cents: 20000, source_type: "saldo_funding", source_ref: "f1", reservation_id: "r1" },
    { id: "e2", account_id: "a", kind: "load", amount_cents: 50000, source_type: "saldo_funding", source_ref: "f2", reservation_id: "r2" },
    { id: "e9", account_id: "a", kind: "spend", amount_cents: 100, source_type: "payment", source_ref: "p", reservation_id: null },
  ],
  saldo_fundings: [
    { id: "f1", account_id: "a", reservation_id: "r1", rail: "cash", amount_cents: 20000, status: "credited", source_ref: "f1",
      stripe_payment_intent: null, cash_shift_id: "s1", entry_id: "e1", credited_at: "2026-12-18T12:00:00Z" },
    { id: "f2", account_id: "a", reservation_id: "r2", rail: "stripe_checkout", amount_cents: 50000, status: "credited",
      source_ref: "cs_test_1", stripe_payment_intent: "pi_test_1", cash_shift_id: null, entry_id: "e2", credited_at: "2026-12-18T12:00:00Z" },
    { id: "f3", account_id: "a", reservation_id: "r3", rail: "stripe_checkout", amount_cents: 9000, status: "refund_due",
      source_ref: "cs_test_3", stripe_payment_intent: "pi_test_3", cash_shift_id: null, entry_id: null, credited_at: null },
  ],
  saldo_refund_obligations: [{ id: "o3", funding_id: "f3", amount_cents: 9000 }],
  saldo_load_reservations: [{ id: "r1", status: "posted" }, { id: "r2", status: "posted" }, { id: "r3", status: "cancelled" }],
  cash_shifts: [{ id: "s1", currency: "MXN", opened_at: "2026-12-18T10:00:00Z", closed_at: null }],
};

describe("the saldo loads money audit", () => {
  it("passes loads backed by their fundings", async () => {
    const said = await audit(books);
    expect(said.bad).toEqual([]);
    expect(said.ok).toHaveLength(5);
  });

  it("catches a load with no receipt, a cash load outside its shift, and a second obligation", async () => {
    const orphan = { ...books, saldo_entries: [...books.saldo_entries,
      { id: "e3", account_id: "a", kind: "load", amount_cents: 100, source_type: "contract", source_ref: "x", reservation_id: "r9" }] };
    expect((await audit(orphan)).bad.join()).toMatch(/no matching funding receipt/);
    const early = { ...books, cash_shifts: [{ ...books.cash_shifts[0], opened_at: "2026-12-18T13:00:00Z" }] };
    expect((await audit(early)).bad.join()).toMatch(/outside their shift/);
    const twice = { ...books, saldo_refund_obligations: [...books.saldo_refund_obligations, { id: "o4", funding_id: "f3", amount_cents: 9000 }] };
    expect((await audit(twice)).bad.join()).toMatch(/do not match their funding/);
    const unposted = { ...books, saldo_load_reservations: [{ id: "r1", status: "pending" }, ...books.saldo_load_reservations.slice(1)] };
    expect((await audit(unposted)).bad.join()).toMatch(/reservation disagrees/);
  });

  it("fails when a table cannot be read", async () => {
    const said = await audit(books, "saldo_fundings");
    expect(said.ok).toEqual([]);
    expect(said.bad.join()).toMatch(/cannot audit saldo loads: saldo_fundings: down/);
  });
});
