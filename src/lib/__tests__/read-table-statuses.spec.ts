import { expect, it, vi } from "vitest";

// sweep-live 5: a MX$40 part payment of a MX$100 table left Tables & QR
// showing MX$100, because the page read order totals without what was paid.
const coverage = vi.hoisted(() => vi.fn());
vi.mock("@/lib/payment-coverage", () => ({ paymentCoverage: coverage }));
import { readTableStatuses } from "@/lib/read-table-statuses";
import { tableStatuses } from "@/lib/table-status";
import type { Order } from "@/lib/types";

const rows = [
  { id: "o1", table_id: "t1", total: 100, currency: "MXN", paid: false, written_off: false, status: "ready" },
  { id: "o2", table_id: "t2", total: 50, currency: null, paid: false, written_off: false, status: "ready" },
  { id: "cart", table_id: "t3", total: 100, currency: "MXN", paid: false, written_off: false, status: "pending_payment" },
];
const db = {
  from: () => {
    let included = rows;
    const q = { select: () => q, eq: () => q, is: () => q, not: () => q, order: () => q,
      neq: (key: "status", value: string) => { included = included.filter(row => row[key] !== value); return q; },
      range: async (from: number) => ({ data: from === 0 ? included : [], error: null }) };
    return q;
  },
};

it("takes what each order already collected off the table's balance", async () => {
  coverage.mockResolvedValue(new Map([["o1", 40], ["o2", 20]]));
  const statuses = await readTableStatuses(db as never, "r1");
  expect(coverage).toHaveBeenCalledWith("r1", expect.arrayContaining([expect.objectContaining({ id: "o1" })]), true);
  expect(statuses.t1.owed).toBe(60);
  expect(statuses.t1.balances).toEqual([{ currency: "MXN", amount: 60 }]);
  expect(statuses.t2.owed, "an order with no currency too").toBe(30);
});

it("excludes unfinished card carts before reading table payment coverage", async () => {
  coverage.mockClear().mockResolvedValue(new Map());
  expect(await readTableStatuses(db as never, "r1")).not.toHaveProperty("t3");
  expect(coverage.mock.calls[0][1].map((o: { id: string }) => o.id)).toEqual(["o1", "o2"]);
});

it("an order with no currency subtracts what it collected", () => {
  const [[, status]] = tableStatuses([{ table_id: "t1", total: 50, collected: 20, paid: false, written_off: false, status: "ready" } as Order]);
  expect(status.owed).toBe(30);
});
