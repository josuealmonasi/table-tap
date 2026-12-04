import { beforeEach, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const state = vi.hoisted(() => ({
  events: [] as string[], membership: null as string | null,
  create: vi.fn(), generate: vi.fn(), send: vi.fn(), reserve: vi.fn(), discard: vi.fn(),
}));
vi.mock("@/lib/api-guard", () => ({ actingOwner: async () => ({ restaurantId: "r1", email: "owner@test.com", userId: "actor" }) }));
vi.mock("@/lib/api-error", () => ({ apiError: async (error: string, status: number) => NextResponse.json({ error }, { status }) }));
vi.mock("@/lib/plan-guard", () => ({ frozenBlocks: async () => null, seatBlocks: async () => null }));
vi.mock("@/lib/plan-server", () => ({ getPlan: async () => ({ limits: {} }), allPlans: async () => [] }));
vi.mock("@/lib/user-log", () => ({ logUserChange: async () => {} }));
vi.mock("@/lib/mail", () => ({ sendMail: state.send }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({
  auth: { admin: { createUser: state.create, generateLink: state.generate } },
  rpc: (name: string, params: unknown) => {
    if (name === "reserve_staff_invite_v1") return state.reserve(params);
    if (name === "discard_staff_invite_v1") return state.discard(params);
    throw new Error(`Unexpected RPC ${name}`);
  },
  from: () => {
    const q = { select: () => q, eq: () => q, neq: () => q,
      maybeSingle: async () => ({ data: state.membership ? { restaurant_id: state.membership } : null }),
      then: (resolve: (v: unknown) => void) => Promise.resolve({ count: 0 }).then(resolve),
    };
    return q;
  },
}) }));
import { POST } from "@/app/api/staff/route";

const userId = "6b1f0c2e-0000-4000-8000-000000000001";
const post = (role = "waiter") => POST(new NextRequest("https://test/api/staff", {
  method: "POST", headers: { cookie: "tt_locale=en" }, body: JSON.stringify({ email: "waiter@test.com", role }),
}));
const generated = (id = userId) => ({ data: { user: { id }, properties: { hashed_token: "fixture-hash" } }, error: null });
beforeEach(() => {
  vi.resetAllMocks();
  state.events = []; state.membership = null;
  state.create.mockImplementation(async () => {
    state.events.push("create"); return { data: { user: { id: userId } }, error: null };
  });
  state.reserve.mockImplementation(async () => {
    state.events.push("membership"); state.membership = "r1"; return { data: "reserved" };
  });
  state.generate.mockImplementation(async () => {
    state.events.push("generate"); expect(state.membership).toBe("r1"); return generated();
  });
  state.send.mockImplementation(async () => {
    state.events.push("send"); expect(state.membership).toBe("r1"); return { sent: true };
  });
  state.discard.mockImplementation(async () => {
    state.events.push("cleanup"); state.membership = null; return { data: true };
  });
});

it("commits the seat before generating and mailing a token for the reserved identity", async () => {
  expect((await post()).status).toBe(200);
  expect(state.events).toEqual(["create", "membership", "generate", "send"]);
  expect(state.reserve).toHaveBeenCalledExactlyOnceWith({
    p_restaurant: "r1", p_actor: "actor", p_user: userId, p_email: "waiter@test.com", p_role: "waiter",
  });
  expect(state.generate).toHaveBeenCalledExactlyOnceWith({ type: "recovery", email: "waiter@test.com" });
  expect(state.send).toHaveBeenCalledWith(expect.objectContaining({
    to: "waiter@test.com", text: expect.stringContaining(`#token_hash=${userId}_fixture-hash&type=staff_invite`),
  }));
  expect(state.discard).not.toHaveBeenCalled();
});

it.each([false, true])("frees the reserved login and seat when sending fails (throws: %s)", async throws => {
  if (throws) state.send.mockRejectedValueOnce(new Error("mailer unavailable"));
  else state.send.mockResolvedValueOnce({ sent: false, reason: "failed" });
  expect((await post()).status).toBe(400);
  expect(state.membership).toBeNull();
  expect(state.discard).toHaveBeenCalledExactlyOnceWith({ p_restaurant: "r1", p_user: userId });
});

it("sends nothing if the membership cannot commit", async () => {
  state.reserve.mockResolvedValueOnce({ error: { message: "insert failed" } });
  expect((await post()).status).toBe(500);
  expect(state.generate).not.toHaveBeenCalled();
  expect(state.send).not.toHaveBeenCalled();
});

it("never cleans up an existing login when creation is refused", async () => {
  state.create.mockResolvedValue({ data: { user: null }, error: { message: "already exists" } });
  expect((await post()).status).toBe(400);
  expect(state.discard).not.toHaveBeenCalled();
  expect(state.generate).not.toHaveBeenCalled();
});

it("releases the reserved login when the acting owner loses authority before the write", async () => {
  state.reserve.mockResolvedValueOnce({ data: "forbidden" });
  expect((await post()).status).toBe(403);
  expect(state.discard).toHaveBeenCalledExactlyOnceWith({ p_restaurant: "r1", p_user: userId });
  expect(state.generate).not.toHaveBeenCalled();
});

it("returns the owner cap when the last owner slot has already been taken", async () => {
  state.reserve.mockResolvedValueOnce({ error: { code: "23514", message: "tt_staff_owner_cap" } });
  const response = await post("owner");
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({ error: "apiErr.ownerCap" });
  expect(state.discard).toHaveBeenCalledOnce();
  expect(state.generate).not.toHaveBeenCalled();
});

it("reports a cleanup error without treating an unconfirmed invite as sent", async () => {
  state.send.mockResolvedValueOnce({ sent: false, reason: "failed" });
  state.discard.mockResolvedValueOnce({ error: { message: "cleanup unavailable" } });
  expect((await post()).status).toBe(500);
});

it("does not mail a token if the address now belongs to a different Auth user", async () => {
  state.generate.mockResolvedValueOnce(generated("replacement"));
  expect((await post()).status).toBe(400);
  expect(state.send).not.toHaveBeenCalled();
  expect(state.discard).toHaveBeenCalledExactlyOnceWith({ p_restaurant: "r1", p_user: userId });
});

it("does not mail a generated token after the reservation has been removed", async () => {
  state.generate.mockImplementationOnce(async () => {
    state.membership = null;
    return generated();
  });
  expect((await post()).status).toBe(400);
  expect(state.send).not.toHaveBeenCalled();
});
