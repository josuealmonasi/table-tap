import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { SupportLimitRefusal } from "@/lib/support-queue";

// Support decides refunds owed and finishes card refunds up to the owner's
// limit (owner design 2026-12-04); above it, and for cash, a manager does.
const state = vi.hoisted(() => ({
  decider: null as null | { actor: { restaurantId: string; email: string; role: string; userId?: string }; limit: number | null },
  manager: null as null | { restaurantId: string; email: string; role: string },
  due: { amount: 500 } as { amount: number } | null,
  operation: { id: "op1", source: "stripe", status: "pending", original_collector: "cashier@x.test", amount: 500 },
}));
vi.mock("@/lib/api-guard", async () => {
  const real = await vi.importActual<typeof import("@/lib/api-guard")>("@/lib/api-guard");
  return {
    actingDecider: async () => state.decider,
    actingManager: async () => state.manager,
    withinDecisionLimit: real.withinDecisionLimit,
  };
});
vi.mock("@/lib/membership", () => ({ getMember: async () => ({ user: null, membership: null }), MANAGES: () => false }));
vi.mock("@/lib/api-error", () => ({ apiError: async (error: string, status: number) => Response.json({ error }, { status }) }));
const refundDue = vi.hoisted(() => vi.fn(async () => ({ ok: true, amount: 500, alreadyInStripe: false })));
vi.mock("@/lib/refund-due", () => ({ refundDue }));
const executeOrderRefund = vi.hoisted(() => vi.fn(async () => true));
vi.mock("@/lib/refunds/operations", () => ({ executeOrderRefund, orderRefunds: async () => [] }));
vi.mock("@/lib/refunds/attribution", () => ({ attributeReturn: async () => Response.json({ ok: true }) }));
vi.mock("@/lib/refunds/prepare", () => ({ prepareReturn: async () => Response.json({ ok: true }) }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (table: string) => {
      const q = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: table === "refunds_due" ? state.due : state.operation, error: null }) };
      return q;
    },
    rpc: async () => ({ data: { outcome: "completed" }, error: null }),
  }),
}));

const { POST: refundsDue } = await import("@/app/api/refunds-due/route");
const { POST: orderRefunds } = await import("@/app/api/order-refunds/route");
const post = (url: string, body: unknown) => new NextRequest(`http://localhost${url}`, { method: "POST", body: JSON.stringify(body) });
const support = (limit: number) => ({ actor: { restaurantId: "r1", email: "soporte@x.test", role: "support", userId: "u-support" }, limit });

beforeEach(() => {
  vi.clearAllMocks();
  state.manager = null;
  state.due = { amount: 500 };
  state.operation = { id: "op1", source: "stripe", status: "pending", original_collector: "cashier@x.test", amount: 500 };
});

describe("Support decides within the owner's limit", () => {
  it("gives back a refund owed at or under the limit", async () => {
    state.decider = support(500);
    expect((await refundsDue(post("/api/refunds-due", { id: "d1" }))).status).toBe(200);
    // With Support's user id, so the database checks the limit itself (sweep-support 1, 4).
    expect(refundDue).toHaveBeenCalledWith(expect.anything(), "r1", "d1", "soporte@x.test", undefined, "u-support");
  });

  it("leaves a refund owed over the limit to a manager", async () => {
    state.decider = support(499.99);
    const res = await refundsDue(post("/api/refunds-due", { id: "d1" }));
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe("apiErr.supportOverLimit");
    expect(refundDue).not.toHaveBeenCalled();
  });

  it("finishes a card refund within the limit and refuses one over it", async () => {
    state.decider = support(1000);
    expect((await orderRefunds(post("/api/order-refunds", { id: "op1" }))).status).toBe(200);
    expect(executeOrderRefund).toHaveBeenCalledWith("r1", "op1", "soporte@x.test", undefined, { allowReview: false, supportUser: "u-support" });
    state.decider = support(100);
    expect((await orderRefunds(post("/api/order-refunds", { id: "op1" }))).status).toBe(403);
    expect(executeOrderRefund).toHaveBeenCalledTimes(1);
  });

  // sweep-support 2, 4: the database refuses on the whole return, or on a
  // limit lowered while the route was loading; the screen says why.
  it("answers the database's own limit refusal as over the limit", async () => {
    state.decider = support(1000);
    vi.mocked(executeOrderRefund).mockRejectedValueOnce(new SupportLimitRefusal());
    const res = await orderRefunds(post("/api/order-refunds", { id: "op1" }));
    expect(res.status).toBe(403);
    expect(await res.json()).toHaveProperty("error");
  });

  it("never confirms cash going back: it holds no drawer", async () => {
    state.decider = support(1000);
    state.operation = { ...state.operation, source: "cash" };
    const res = await orderRefunds(post("/api/order-refunds", { id: "op1", confirmReturned: true, drawer: "me" }));
    expect((await res.json()).error).toBe("apiErr.supportCashRefund");
  });

  it("refuses manager review for Support before invoking the refund executor", async () => {
    state.decider = support(1000);
    state.operation.status = "review";
    const res = await orderRefunds(post("/api/order-refunds", { id: "op1" }));
    expect(res.status).toBe(403);
    expect(executeOrderRefund).not.toHaveBeenCalled();
  });

  it("cannot prepare or attribute a refund: choosing what goes back is a manager's", async () => {
    state.decider = support(1000);
    for (const action of ["prepare", "attribute"]) {
      expect((await orderRefunds(post("/api/order-refunds", { action }))).status).toBe(403);
    }
  });

  it("a manager is not limited", async () => {
    state.decider = { actor: { restaurantId: "r1", email: "m@x.test", role: "manager" }, limit: null };
    state.due = { amount: 99_999 };
    expect((await refundsDue(post("/api/refunds-due", { id: "d1" }))).status).toBe(200);
  });
});
