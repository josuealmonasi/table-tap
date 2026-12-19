import { NextRequest } from "next/server";
import { beforeEach, expect, it, vi } from "vitest";
import { PATCH } from "@/app/api/costs/ingredients/route";

const id = "6b1f0c2e-0000-4000-8000-000000000001";
const state = vi.hoisted(() => ({
  row: { id: "", name: "Milk", unit: "ml", pack_size: 1000, pack_price: 150, supplier: null as string | null },
  written: {} as Record<string, unknown>,
  onUpdate: () => {},
  rpc: vi.fn(),
}));
vi.mock("@/lib/api-guard", () => ({ actingManager: async () => ({ restaurantId: "r", email: "owner" }) }));
vi.mock("@/lib/plan-guard", () => ({ frozenBlocks: async () => null, planBlocks: async () => null }));
vi.mock("@/lib/activity-log", () => ({ logEvent: async () => {} }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc: state.rpc }) }));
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
  state.row = { id, name: "Milk", unit: "ml", pack_size: 1000, pack_price: 150, supplier: null };
  state.written = {};
  state.onUpdate = () => {};
  state.rpc.mockReset().mockResolvedValue({ error: null });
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

const rebase = { unit: "g", packSize: "2", packUnit: "kg", packPrice: "100", supplier: null };

it("passes the corrected pack in base units through the authenticated RPC", async () => {
  expect((await save(rebase)).status).toBe(200);
  expect(state.rpc).toHaveBeenCalledWith("change_ingredient_unit_v1", {
    p_restaurant: "r", p_ingredient: id, p_unit: "g", p_pack_size: 2000, p_pack_price: 100,
  });
  expect(state.written).toEqual({});
});

it("maps the RPC's locked-unit refusal and skips the other edits", async () => {
  state.rpc.mockResolvedValue({ error: { code: "PT409", message: "ingredient_unit_locked" } });
  const response = await save({ ...rebase, name: "Renamed" });
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({ key: "apiErr.ingredientUnitLocked" });
  expect(state.written).toEqual({});
});

it("validates a supplied unit instead of silently discarding it", async () => {
  const response = await save({ ...rebase, unit: "kg" });
  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({ key: "apiErr.ingredientUnit" });
  expect(state.rpc).not.toHaveBeenCalled();
});

it("does not reapply the pack when retrying a unit change that already committed", async () => {
  state.row = { ...state.row, unit: "g", pack_size: 2000, pack_price: 100 };
  const response = await save({ ...rebase, name: "Renamed", originalPackSize: 1000, originalPackPrice: 150 });
  expect(response.status).toBe(200);
  expect(state.rpc).not.toHaveBeenCalled();
  expect(state.written).toMatchObject({ name: "Renamed" });
  expect(state.written).not.toHaveProperty("pack_size");
});
