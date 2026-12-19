import { describe, expect, it, vi } from "vitest";
import { compareTerminalLedger, terminalLedger } from "../../../scripts/money-terminal-ledger.mjs";
import { depositDays } from "@/lib/terminal";

const at = "2026-12-10T18:00:00.000Z", later = "2026-12-10T20:00:00.000Z";
const base = { restaurant_id: "r", currency: "MXN" };
const rows = (extra: object = {}) => ({
  payments: [], orders: [], order_adjustments: [], refund_allocations: [], refund_operations: [], payment_allocations: [],
  saldo_fundings: [
    { ...base, id: "top-up", rail: "terminal", status: "credited", amount_cents: 10000, credited_at: at },
    { ...base, id: "online", rail: "stripe_checkout", status: "credited", amount_cents: 5000, credited_at: at },
    { ...base, id: "cash", rail: "cash", status: "credited", amount_cents: 700, credited_at: at },
  ],
  saldo_refunds: [{ restaurant_id: "r", id: "g1", funding_id: "top-up" }, { restaurant_id: "r", id: "g2", funding_id: "online" }],
  saldo_refund_payouts: [
    { ...base, id: "x1", refund_id: "g1", method: "terminal", amount_cents: 4000, paid_at: later },
    { ...base, id: "x2", refund_id: "g2", method: "terminal", amount_cents: 5000, paid_at: later },
    { ...base, id: "x3", refund_id: null, method: "cash", amount_cents: 100, paid_at: later },
  ],
  ...extra,
});

describe("Saldo on the restaurant's terminal", () => {
  it("rebuilds the top-up and what was given back there, and nothing else", () => {
    const { receipts, returns } = terminalLedger(rows(), "r", "MXN");
    expect(receipts.map((r: { id: string; amount: number }) => [r.id, r.amount])).toEqual([["top-up", 100]]);
    expect(returns.map((r: { id: string; payment_id: string | null; amount: number }) => [r.id, r.payment_id, r.amount]))
      .toEqual([["saldo:x1", "top-up", 40], ["saldo:x2", null, 50]]);
    expect(terminalLedger(rows(), "other", "MXN").receipts).toEqual([]);
  });

  it("fails when the report's ledger loses a top-up or changes a return", () => {
    const expected = terminalLedger(rows(), "r", "MXN");
    const projected = [...expected.receipts, ...expected.returns];
    const bad = vi.fn();
    compareTerminalLedger(expected, projected, bad);
    expect(bad).not.toHaveBeenCalled();
    compareTerminalLedger(expected, projected.filter(r => r.id !== "top-up"), bad);
    compareTerminalLedger(expected, projected.map(r => r.id === "saldo:x2" ? { ...r, payment_id: "top-up" } : r), bad);
    expect(bad).toHaveBeenCalledTimes(2);
  });

  it("the report takes a same-day return with its fee, and an online top-up's return whole", () => {
    const { receipts, returns } = terminalLedger(rows(), "r", "MXN");
    const days = depositDays([...receipts, ...returns], [], 10, 1, "America/Mexico_City", "2026-12-10");
    expect(days).toHaveLength(1);
    // 60 left of the top-up less 10%, less the whole 50.
    expect(days[0]).toMatchObject({ day: "2026-12-10", takings: 60, fee: 6, givenBack: 50, expected: 4 });
  });
});
