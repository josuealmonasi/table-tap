import { beforeEach, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const state = vi.hoisted(() => ({ actor: vi.fn(), rpc: vi.fn(), log: vi.fn(), on: vi.fn() }));
vi.mock("@/lib/api-guard", () => ({ actingCardKeeper: state.actor }));
vi.mock("@/lib/api-error", () => ({ apiError: async (error: string, status: number) => NextResponse.json({ error }, { status }) }));
vi.mock("@/lib/plan-server", () => ({ getPlan: async () => ({ limits: {} }) }));
vi.mock("@/lib/activity-log", () => ({ logEvent: state.log }));
vi.mock("@/lib/loyalty/server", () => ({
  loyaltyOn: state.on,
  standingAfter: async (_r: string, _c: string, row: { progress: number; goal: number }) => ({ standing: { visits: row.progress, goal: row.goal }, round: 0 }),
}));
vi.mock("@/lib/loyalty/credential", () => ({ cardIdForCode: async () => "card" }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ rpc: state.rpc }) }));

import { POST } from "../route";

const CODE = "ABCDEFGH2345";
const send = (body: object) => POST(new NextRequest("https://tabletap.shop/api/loyalty/adjust", { method: "POST", body: JSON.stringify(body) }));

beforeEach(() => {
  vi.resetAllMocks();
  state.actor.mockResolvedValue({ restaurantId: "r", role: "support", email: "help@test.com" });
  state.on.mockResolvedValue(true);
  state.rpc.mockResolvedValue({ data: [{ progress: 3, goal: 8, refusal: null }], error: null });
});

it("refuses anyone who is not owner, manager or Support", async () => {
  state.actor.mockResolvedValue(null);
  expect((await send({ code: CODE, delta: 1, reason: "missed visit" })).status).toBe(403);
  expect(state.rpc).not.toHaveBeenCalled();
});

it.each([[0], [4], [-4], [1.5], ["1"]])("refuses a delta of %s before the database", async delta => {
  expect((await send({ code: CODE, delta, reason: "missed visit" })).status).toBe(400);
  expect(state.rpc).not.toHaveBeenCalled();
});

it.each([[""], ["ab"], ["x".repeat(121)], [null]])("refuses a reason of %j", async reason => {
  const res = await send({ code: CODE, delta: 1, reason });
  expect(res.status).toBe(400);
  expect(await res.json()).toEqual({ error: "apiErr.adjustReason" });
});

it("refuses while the program is off", async () => {
  state.on.mockResolvedValue(false);
  expect((await send({ code: CODE, delta: 1, reason: "missed visit" })).status).toBe(409);
  expect(state.rpc).not.toHaveBeenCalled();
});

it.each([["belowZero", "apiErr.adjustBelowZero"], ["aboveGoal", "apiErr.adjustAboveGoal"]])("says why the database refused (%s)", async (refusal, error) => {
  state.rpc.mockResolvedValue({ data: [{ progress: 8, goal: 8, refusal }], error: null });
  const res = await send({ code: CODE, delta: 1, reason: "missed visit" });
  expect(res.status).toBe(409);
  expect(await res.json()).toEqual({ error });
  expect(state.log).not.toHaveBeenCalled();
});

it("answers 404 for a card that is not this restaurant's", async () => {
  state.rpc.mockResolvedValue({ data: [], error: null });
  expect((await send({ code: CODE, delta: 1, reason: "missed visit" })).status).toBe(404);
});

it("adjusts, then logs who did it, by how much and why", async () => {
  const res = await send({ code: CODE, delta: -2, reason: "  stamped   twice " });
  expect(res.status).toBe(200);
  expect(state.rpc).toHaveBeenCalledWith("loyalty_adjust_by_card", {
    p_restaurant: "r", p_card: "card", p_actor: "help@test.com", p_delta: -2, p_reason: "stamped twice",
  });
  expect(state.log).toHaveBeenCalledWith(expect.objectContaining({ actor: "help@test.com", entity: "loyalty", action: "adjusted" }));
  expect(state.log.mock.calls[0][0].detail).toMatch(/note=-2.*stamped.*twice/);
});
