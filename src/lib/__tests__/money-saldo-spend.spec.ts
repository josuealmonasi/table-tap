import { describe, expect, it } from "vitest";
import { checkSaldoSpend } from "../../../scripts/money-saldo-spend.mjs";

type Rows = Record<string, Record<string, unknown>[]>;

async function audit(tables: Rows, failing?: string) {
  const said: { ok: string[]; bad: string[] } = { ok: [], bad: [] };
  const db = { from: (table: string) => ({ select: () => table }) };
  const all = async (build: () => string) => {
    const table = build();
    return table === failing ? { data: null, error: { message: "down" } } : { data: tables[table] ?? [], error: null };
  };
  await checkSaldoSpend(db, all, { ok: (w: string) => said.ok.push(w), bad: (w: string) => said.bad.push(w) });
  return said;
}

const QUOTE = "11111111-1111-4111-8111-111111111111";
const plain = { restaurant_id: "r", tip: 0, currency: "MXN", stripe_payment_intent: null, terminal_ref: null, cash_shift_id: null, account_id: null };
const saldo = { ...plain, id: "p1", amount: "60.10", method: "saldo", client_ref: `saldo:${QUOTE}:1` };
const cash = { ...plain, id: "p2", amount: 49.9, tip: 10, method: "cash", cash_shift_id: "s", client_ref: `saldo:${QUOTE}:2` };
const debit = { id: "e1", restaurant_id: "r", kind: "spend", amount_cents: 6010, source_type: "payment", source_ref: "p1" };
const books: Rows = {
  payments: [saldo, cash, { ...plain, id: "p3", amount: 5, method: "card", client_ref: "split:x" }],
  saldo_entries: [debit, { id: "e9", restaurant_id: "r", kind: "load", amount_cents: 1, source_type: "saldo_funding", source_ref: "f" }],
  saldo_quotes: [{ id: QUOTE, restaurant_id: "r", status: "settled", saldo_cents: 6010, total_cents: 11000 },
    { id: "open", restaurant_id: "r", status: "open", saldo_cents: 1, total_cents: 1 }],
};

describe("the saldo spend money audit", () => {
  it("passes a mixed sale whose balance part has its one debit", async () => {
    const said = await audit(books);
    expect(said.bad).toEqual([]);
    expect(said.ok).toHaveLength(4);
  });

  it.each([
    ["no debit", { ...books, saldo_entries: [] }, /without exactly one matching debit/],
    ["two debits", { ...books, saldo_entries: [debit, { ...debit, id: "e2" }] }, /without exactly one matching debit/],
    ["a debit of another amount", { ...books, saldo_entries: [{ ...debit, amount_cents: 6000 }] }, /without exactly one matching debit/],
    ["a debit whose payment is cash", { ...books, saldo_entries: [debit, { ...debit, id: "e2", source_ref: "p2" }] }, /of another tender/],
    ["a saldo payment with a tip", { ...books, payments: [{ ...saldo, tip: 1 }, cash] }, /another tender's facts/],
    ["a quote short of its cash", { ...books, payments: [saldo] }, /disagree with their payments/],
    ["payments of an open quote", { ...books, saldo_quotes: [] }, /disagree with their payments/],
  ] as [string, Rows, RegExp][])("catches %s", async (_, rows, message) => {
    expect((await audit(rows)).bad.join()).toMatch(message);
  });

  it("never reports success for books it could not read", async () => {
    expect((await audit(books, "saldo_entries")).bad.join()).toMatch(/cannot audit saldo spending/);
  });
});
