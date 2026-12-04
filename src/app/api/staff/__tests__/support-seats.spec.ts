import { beforeEach, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

// Support has its own pool of seats (max_support): inviting it, or moving a
// login into or out of it, checks that pool and never the team's (backlog 116).
const state = vi.hoisted(() => ({
  rpc: vi.fn(), member: vi.fn(), filters: [] as string[], seat: vi.fn(), supportSeat: vi.fn(), invite: vi.fn(),
}));
vi.mock("@/lib/api-guard", () => ({ actingOwner: async () => ({ restaurantId: "restaurant", email: "owner@test.com", userId: "owner" }) }));
vi.mock("@/lib/api-error", () => ({ apiError: async (error: string, status: number) => NextResponse.json({ error }, { status }) }));
vi.mock("@/lib/plan-guard", () => ({ frozenBlocks: async () => null, seatBlocks: state.seat, supportSeatBlocks: state.supportSeat }));
vi.mock("@/lib/plan-server", () => ({ getPlan: async () => ({ limits: { allows_kitchen_board: true } }), allPlans: async () => [] }));
vi.mock("@/lib/user-log", () => ({ logUserChange: vi.fn() }));
vi.mock("@/lib/staff-invite", () => ({ inviteStaff: state.invite }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({
  rpc: state.rpc,
  from: () => {
    const q = {
      select: () => q, eq: (column: string, value: string) => { if (column === "role") state.filters.push(`=${value}`); return q; },
      neq: (column: string, value: string) => { state.filters.push(`!=${value}`); return q; },
      single: state.member,
      then: (resolve: (r: { count: number }) => unknown) => resolve({ count: 1 }),
    };
    return q;
  },
}) }));

import { PATCH, POST } from "../route";

const endpoint = "https://tabletap.shop/api/staff";
const invite = (role: string) => POST(new NextRequest(endpoint, { method: "POST", body: JSON.stringify({ email: "new@test.com", role }) }));
const rerole = (role: string) => PATCH(new NextRequest(endpoint, { method: "PATCH", body: JSON.stringify({ id: "member", role }) }));
const full = NextResponse.json({ error: "full" }, { status: 403 });

beforeEach(() => {
  vi.resetAllMocks();
  state.filters = [];
  state.member.mockResolvedValue({ data: { id: "member", role: "waiter", restaurant_id: "restaurant" } });
  state.invite.mockResolvedValue(null);
  state.rpc.mockResolvedValue({ data: { outcome: "updated", email: "crew@test.com" } });
});

it("counts Support's own seats when Support is invited, and refuses a full pool", async () => {
  state.supportSeat.mockResolvedValue(full);
  expect((await invite("support")).status).toBe(403);
  expect(state.filters).toEqual(["=support"]);
  expect(state.seat).not.toHaveBeenCalled();
  expect(state.invite).not.toHaveBeenCalled();
});

it("counts the team without Support when anyone else is invited", async () => {
  state.seat.mockResolvedValue(null);
  expect((await invite("waiter")).status).toBe(200);
  expect(state.filters).toEqual(["!=support"]);
  expect(state.supportSeat).not.toHaveBeenCalled();
});

it("checks Support's pool when a login moves into Support, and the team's when it moves out", async () => {
  state.supportSeat.mockResolvedValue(full);
  expect((await rerole("support")).status).toBe(403);
  expect(state.rpc).not.toHaveBeenCalled();

  state.member.mockResolvedValue({ data: { id: "member", role: "support", restaurant_id: "restaurant" } });
  state.seat.mockResolvedValue(null);
  expect((await rerole("cashier")).status).toBe(200);
  expect(state.seat).toHaveBeenCalledOnce();
});

it("checks no seats when a login moves within the team", async () => {
  expect((await rerole("cashier")).status).toBe(200);
  expect(state.seat).not.toHaveBeenCalled();
  expect(state.supportSeat).not.toHaveBeenCalled();
});
