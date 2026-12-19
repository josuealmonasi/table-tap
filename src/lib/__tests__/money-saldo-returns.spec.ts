import { describe, expect, it } from "vitest";
import { checkSaldoReturns } from "../../../scripts/money-saldo-returns.mjs";

type Rows = Record<string, Record<string, unknown>[]>;

async function audit(tables: Rows, failing?: string) {
  const said: { ok: string[]; bad: string[] } = { ok: [], bad: [] };
  const db = { from: (table: string) => ({ select: () => table }) };
  const all = async (build: () => string) => {
    const table = build();
    return table === failing ? { data: null, error: { message: "down" } } : { data: tables[table] ?? [], error: null };
  };
  await checkSaldoReturns(db, all, { ok: (w: string) => said.ok.push(w), bad: (w: string) => said.bad.push(w) });
  return said;
}

const r = "r";
const credit = { id: "c1", restaurant_id: r, account_id: "a", kind: "return", amount_cents: 2500, paid_delta_cents: 2000,
  bonus_delta_cents: 500, source_type: "refund_allocation", source_ref: "f1", spend_entry_id: "s1" };
const spend = { id: "s1", restaurant_id: r, account_id: "a", kind: "spend", amount_cents: 4000, paid_delta_cents: -2000,
  bonus_delta_cents: -2000, source_type: "payment", source_ref: "p1", spend_entry_id: null };
const refund = { id: "f1", restaurant_id: r, operation_id: "o1", allocation_id: "n1", amount: "25.00", tip: 0 };
const back = { id: "b1", entry_id: "c1", draw_id: "d1", lot_id: "paid", amount_cents: 2000 };
const books: Rows = {
  payments: [{ id: "p1", restaurant_id: r, method: "saldo" }, { id: "p2", restaurant_id: r, method: "cash" }],
  payment_allocations: [{ id: "n1", restaurant_id: r, payment_id: "p1" }, { id: "n2", restaurant_id: r, payment_id: "p2" }],
  refund_operations: [{ id: "o1", restaurant_id: r, source: "saldo", status: "succeeded", completed_at: "2026-12-18T12:00:00Z" },
    { id: "o2", restaurant_id: r, source: "cash", status: "pending", completed_at: null }],
  refund_allocations: [refund, { id: "f2", restaurant_id: r, operation_id: "o2", allocation_id: "n2", amount: 37.5, tip: 5 }],
  saldo_entries: [spend, credit],
  saldo_lots: [{ id: "paid", kind: "paid" }, { id: "bonus", kind: "bonus" }],
  saldo_lot_draws: [{ id: "d1", entry_id: "s1", lot_id: "paid", amount_cents: 2000 }, { id: "d2", entry_id: "s1", lot_id: "bonus", amount_cents: 2000 }],
  saldo_lot_returns: [back, { id: "b2", entry_id: "c1", draw_id: "d2", lot_id: "bonus", amount_cents: 500 }],
};
const [, bonusBack] = books.saldo_lot_returns;

describe("the saldo returns money audit", () => {
  it("passes a mixed sale partly given back", async () => {
    const said = await audit(books);
    expect(said.bad).toEqual([]);
    expect(said.ok).toHaveLength(4);
  });

  it.each([
    ["a refund with no credit", { ...books, saldo_entries: [spend], saldo_lot_returns: [] }, /1 saldo return\(s\) without their credit/],
    ["a credit with no refund", { ...books, refund_allocations: [] }, /1 credit\(s\) without their return/],
    ["a credit of another amount", { ...books, refund_allocations: [{ ...refund, amount: 24 }] }, /without their credit/],
    ["a return still waiting for somebody", { ...books,
      refund_operations: [{ ...books.refund_operations[0], status: "pending", completed_at: null }, books.refund_operations[1]] }, /without their credit/],
    ["saldo sent to the terminal", { ...books,
      refund_operations: [{ ...books.refund_operations[0], source: "terminal" }, books.refund_operations[1]] }, /sent to another tender/],
    ["a credit put on one lot only", { ...books, saldo_lot_returns: [back] }, /do not match the lots/],
    ["a draw given back beyond what it took", { ...books, saldo_lot_returns: [{ ...back, amount_cents: 2001 }, bonusBack] },
      /1 draw\(s\) given back more/],
    ["a sale given back twice", { ...books, saldo_entries: [spend, credit, { ...credit, id: "c2" }] }, /1 sale\(s\) and 0 draw/],
  ] as [string, Rows, RegExp][])("catches %s", async (_, rows, message) => {
    expect((await audit(rows)).bad.join()).toMatch(message);
  });

  it.each(Object.keys(books))("never reports success when %s cannot be read", async table => {
    const said = await audit(books, table);
    expect(said.ok).toEqual([]);
    expect(said.bad.join()).toMatch(/cannot audit saldo returns/);
  });
});
