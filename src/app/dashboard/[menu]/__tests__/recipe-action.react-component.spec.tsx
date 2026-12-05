import { beforeEach, expect, it, vi } from "vitest";

const { manager, plan, db, from } = vi.hoisted(() => ({ manager: vi.fn(), plan: vi.fn(), db: vi.fn(), from: vi.fn() }));
vi.mock("@/lib/api-guard", () => ({ actingManagerWithRestaurant: manager }));
vi.mock("@/lib/plan-server", () => ({ getPlan: plan }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: db }));
import { openMenuRecipe } from "../recipe-action";

const itemId = "90f7d45d-8770-4e30-9291-c6ca5f0fd33d";
beforeEach(() => {
  vi.resetAllMocks();
  manager.mockResolvedValue({ actor: { restaurantId: "own-restaurant" } });
  plan.mockResolvedValue({ limits: { allows_costs: true } });
  db.mockReturnValue({ from });
});

it("refuses callers without owner or manager access before reading Costs", async () => {
  manager.mockResolvedValueOnce(null);
  await expect(openMenuRecipe(itemId)).resolves.toBeNull();
  expect(plan).not.toHaveBeenCalled();
  expect(db).not.toHaveBeenCalled();
});

it("refuses a plan without Costs before reading ingredients or recipes", async () => {
  plan.mockResolvedValueOnce({ limits: { allows_costs: false } });
  await expect(openMenuRecipe(itemId)).resolves.toBeNull();
  expect(db).not.toHaveBeenCalled();
});

it("looks up the product under the caller's restaurant before reading Costs", async () => {
  const query = { select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn().mockResolvedValue({ data: null }) };
  from.mockReturnValue(query);
  await expect(openMenuRecipe(itemId)).resolves.toBeNull();
  expect(from).toHaveBeenCalledExactlyOnceWith("menu_items");
  expect(query.eq.mock.calls).toEqual([
    ["restaurant_id", "own-restaurant"], ["id", itemId], ["is_addon", false],
  ]);
});
