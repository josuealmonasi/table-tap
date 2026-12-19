import { beforeEach, expect, it, vi } from "vitest";
import type { PlanLimits } from "@/lib/plan";
import { readStockEmail } from "../read";
import { withDefaults } from "../settings";

const { readStock } = vi.hoisted(() => ({ readStock: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/costs/stock-server", () => ({ USE_WINDOW_DAYS: 14, readStock }));

const now = new Date("2026-12-04T12:00:00Z");
const since = "2026-11-20T12:00:00.000Z";
const tracked = [{ id: "dish", name: "Taco", stock: 5 }, { id: "extra", name: "Salsa", stock: 12 }];
const rows: Record<string, unknown[]> = {
  menu_items: tracked,
  orders: [{ items: [{ itemId: "dish", qty: 2, extras: [{ id: "extra" }] }, {
    itemId: "bundle", qty: 2, comboId: "combo", components: [{ itemId: "dish", qty: 3 }],
  }] }],
  waste_entries: [{ item_id: "dish", quantity: 3 }],
};
const inspect = vi.fn();
const db = {
  from(table: string) {
    let result = rows[table];
    const query = {
      select: () => query,
      order: () => query,
      eq: (column: string, value: unknown) => { inspect(table, "eq", column, value); return query; },
      neq: (column: string, value: unknown) => { inspect(table, "neq", column, value); return query; },
      not: (column: string, operation: string, value: unknown) => { inspect(table, "not", column, operation, value); return query; },
      lte: (column: string, value: unknown) => {
        inspect(table, "lte", column, value);
        if (typeof value === "number" && column === "stock") result = tracked.filter(item => item.stock <= value);
        return query;
      },
      gte: (column: string, value: unknown) => { inspect(table, "gte", column, value); return query; },
      range: (start: number) => Promise.resolve({ data: start === 0 ? result : [] }),
    };
    return query;
  },
} as unknown as Parameters<typeof readStockEmail>[0];
const plan = (allows_inventory: boolean, allows_costs: boolean): PlanLimits =>
  ({ allows_inventory, allows_costs } as PlanLimits);

beforeEach(() => {
  vi.clearAllMocks();
  readStock.mockResolvedValue({
    ingredients: [{ id: "c", name: "Chile", unit: "g" }, { id: "s", name: "Salt", unit: "g" }],
    onHand: { c: 7, s: null }, recent: { c: 42 }, suggestions: [{ ingredientId: "c" }],
  });
});

it("qualifies products at the threshold and uses scoped paid orders, stock demand and product waste", async () => {
  const report = await readStockEmail(db, "r1", 5, plan(true, false), withDefaults({ enabled: true }), now);
  expect(report).toEqual({ products: [{ name: "Taco", unit: "pza", onHand: 5, usedLast14Days: 11 }], ingredients: [] });
  expect(readStock).not.toHaveBeenCalled();
  for (const table of Object.keys(rows)) expect(inspect).toHaveBeenCalledWith(table, "eq", "restaurant_id", "r1");
  expect(inspect).toHaveBeenCalledWith("menu_items", "not", "stock", "is", null);
  expect(inspect).toHaveBeenCalledWith("orders", "eq", "paid", true);
  expect(inspect).toHaveBeenCalledWith("orders", "neq", "status", "cancelled");
  expect(inspect).toHaveBeenCalledWith("orders", "gte", "created_at", since);
  expect(inspect).toHaveBeenCalledWith("waste_entries", "gte", "created_at", since);
  expect(inspect).toHaveBeenCalledWith("waste_entries", "not", "item_id", "is", null);
  expect(inspect).toHaveBeenCalledWith("waste_entries", "not", "reason", "in", "(spoiled,unsold,returned)");
});

it("takes low ingredients from suggestions and includes unknown stock only as unknown in an all-items report", async () => {
  const low = await readStockEmail(db, "r1", 5, plan(false, true), withDefaults({ enabled: true }), now);
  expect(low).toEqual({ products: [], ingredients: [{ name: "Chile", unit: "g", onHand: 7, usedLast14Days: 42 }] });
  expect(inspect).not.toHaveBeenCalled();
  const all = await readStockEmail(db, "r1", 5, plan(true, true), withDefaults({ enabled: true, scope: "all" }), now);
  expect(all.products).toHaveLength(2);
  expect(all.ingredients).toContainEqual({ name: "Salt", unit: "g", onHand: null, usedLast14Days: 0 });
  expect(readStock).toHaveBeenCalledWith("r1", now, db);
});
