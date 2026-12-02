import { NextRequest } from "next/server";
import { beforeEach, expect, it, vi } from "vitest";
import { PATCH } from "@/app/api/costs/ingredients/route";

const id = "6b1f0c2e-0000-4000-8000-000000000001";
const state = vi.hoisted(() => ({
  row: { id: "", unit: "ml", pack_size: 1000, pack_price: 150, supplier: null as string | null },
  written: {} as Record<string, unknown>,
  onUpdate: () => {},
}));
vi.mock("@/lib/api-guard", () => ({ actingManager: async () => ({ restaurantId: "r", email: "owner" }) }));
vi.mock("@/lib/plan-guard", () => ({ frozenBlocks: async () => null, planBlocks: async () => null }));
vi.mock("@/lib/activity-log", () => ({ logEvent: async () => {} }));
vi.mock("@/lib/api-error", () => ({ apiError: async (key: string, status: number) => Response.json({ key }, { status }) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({
  from: () => {
    const filters = new Map<string, unknown>();
    let changes: Record<string, unknown> | undefined;
    const q = {
      select: () => q,
      is: () => q,
      eq: (column: string, value: unknown) => { filters.set(column, value); return q; },
      update: (fields: Record<string, unknown>) => { changes = fields; return q; },
      maybeSingle: async () => ({ data: { ...state.row } }),
      then: (resolve: (value: unknown) => void) => {
        state.onUpdate();
        const matches = Object.entries(state.row).every(([key, value]) => !filters.has(key) || filters.get(key) === value);
        state.written = matches && changes ? changes : {};
        Object.assign(state.row, state.written);
        resolve({ data: matches ? [{ id }] : [] });
      },
    };
    return q;
  },
}) }));

beforeEach(() => {
  state.row = { id, unit: "ml", pack_size: 1000, pack_price: 150, supplier: null };
  state.written = {};
  state.onUpdate = () => {};
});

const save = (pack: object = {}) => PATCH(new NextRequest("https://test/api/costs/ingredients", {
  method: "PATCH", body: JSON.stringify({ id, name: "Milk", supplier: "Dairy", ...pack }),
}));

it("changes the supplier without writing the price that the delivery just replaced", async () => {
  expect((await save()).status).toBe(200);
  expect(state.written).not.toHaveProperty("pack_price");
  expect(state.row).toMatchObject({ pack_price: 150, supplier: "Dairy" });
});

it("refuses an edited pack price if a delivery changed the price before the write", async () => {
  state.onUpdate = () => { state.row.pack_price = 175; };
  const response = await save({ packPrice: "120", originalPackPrice: 150 });
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({ key: "apiErr.ingredientPackChanged" });
  expect(state.row.pack_price).toBe(175);
});
