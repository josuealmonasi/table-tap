import { beforeEach, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const s = vi.hoisted(() => ({ actor: vi.fn(), blocks: vi.fn(), read: vi.fn() }));
vi.mock("@/lib/api-guard", () => ({ actingManager: s.actor }));
vi.mock("@/lib/api-error", () => ({ apiError: async (error: string, status: number) => NextResponse.json({ error }, { status }) }));
vi.mock("@/lib/costs/guard", async () => ({ ...await vi.importActual<object>("@/lib/costs/guard"), costsBlocks: s.blocks }));
vi.mock("@/lib/costs/menu-recipe", () => ({ readMenuRecipe: s.read }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));

import { GET } from "../route";

const ITEM = "90f7d45d-8770-4e30-9291-c6ca5f0fd33d";
const get = (item: string | null) => GET(new NextRequest(`https://tabletap.shop/api/costs/recipe${item === null ? "" : `?item=${item}`}`));

beforeEach(() => {
  vi.resetAllMocks();
  s.actor.mockResolvedValue({ restaurantId: "own-restaurant", role: "manager", email: "m@test.com" });
  s.blocks.mockResolvedValue(null);
  s.read.mockResolvedValue({ product: { id: ITEM }, recipes: [], ingredients: [], feeRate: 0, taxPct: 16, currency: "MXN" });
});

it("refuses anyone who cannot open Costos before reading anything", async () => {
  s.actor.mockResolvedValue(null);
  expect((await get(ITEM)).status).toBe(403);
  expect(s.blocks).not.toHaveBeenCalled();
  expect(s.read).not.toHaveBeenCalled();
});

it("refuses a plan without Costs before reading the recipe", async () => {
  s.blocks.mockResolvedValue(NextResponse.json({ error: "apiErr.planLocked" }, { status: 402 }));
  expect((await get(ITEM)).status).toBe(402);
  expect(s.read).not.toHaveBeenCalled();
});

it.each([[null], ["not-a-uuid"]])("refuses an item of %j", async item => {
  expect((await get(item)).status).toBe(400);
  expect(s.read).not.toHaveBeenCalled();
});

it("reads only under the caller's own restaurant, and answers 404 for another's product", async () => {
  s.read.mockResolvedValue(null);
  expect((await get(ITEM)).status).toBe(404);
  expect(s.read).toHaveBeenCalledExactlyOnceWith("own-restaurant", ITEM);
});

it("answers the recipe editor's data", async () => {
  const res = await get(ITEM);
  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({ product: { id: ITEM }, currency: "MXN" });
});
