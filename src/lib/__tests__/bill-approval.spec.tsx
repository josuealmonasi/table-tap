import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import { readFileSync } from "node:fs";

const { state, mutate, rpc, log, resolve } = vi.hoisted(() => ({
  state: { amount: 10, total: 1000, missing: false, readError: false, mixed: false },
  mutate: vi.fn(), rpc: vi.fn(), log: vi.fn(), resolve: vi.fn(),
}));
vi.mock("@/lib/whole-bill-pages", () => ({ resolveCheckoutPages: resolve }));
vi.mock("@/lib/api-guard", () => { const guard = { actingManager: async () => ({ restaurantId: "r1", email: "manager", role: "manager" }) };
  return { ...guard, actingDecider: async () => { const a = await guard.actingManager(); return a ? { actor: a, limit: null } : null; }, withinDecisionLimit: () => true }; });
vi.mock("@/lib/api-error", () => ({ apiError: async (error: string, status: number) => NextResponse.json({ error }, { status }) }));
vi.mock("@/lib/activity-log", () => ({ logEvent: log }));
vi.mock("@/lib/table-session", () => ({ closeSessionsFor: async () => {} }));
vi.mock("@/lib/apply-write-off", () => ({ applyWriteOff: mutate }));
vi.mock("@/lib/apply-bill-discount", () => ({ applyToOrders: mutate }));
vi.mock("@/lib/coupon-service", () => ({
  findCoupon: async () => ({ id: "c1", code: "FREE", kind: "percent", value: 100 }),
  couponProblem: () => null,
  toAppliedCoupon: (coupon: unknown) => coupon,
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({
  rpc,
  from: (table: string) => {
    const orders = [{ id: "o1", total: state.total, paid: false, written_off: false, status: "received", session_id: "s1", currency: "MXN" }];
    if (state.mixed) orders.push({ ...orders[0], id: "o2", paid: true, currency: "USD" });
    const answer = () => table === "bill_splits" ? { data: [], error: null } : table === "orders"
      ? { data: state.missing ? [] : orders, error: state.readError ? { message: "down" } : null }
      : { data: { id: "ask", order_ids: orders.map(order => order.id), amount: state.amount, code: "FREE", reason: "walkout", status: "pending" }, error: null };
    const q: Record<string, unknown> = {};
    for (const m of ["select", "eq", "in", "is", "update"]) q[m] = () => q;
    q.maybeSingle = async () => answer();
    q.then = (resolve: (a: unknown) => unknown) => Promise.resolve(answer()).then(resolve);
    return q;
  },
}) }));
const { POST: writeOff } = await import("@/app/api/bill/write-off/approve/route");
const { POST: discount } = await import("@/app/api/bill/discount/approve/route");
const request = (reviewedAmount?: number, approve = true) => new NextRequest("http://localhost/api/bill/approve", {
  method: "POST", body: JSON.stringify({ requestId: "ask", approve, reviewedAmount }),
});
beforeEach(() => {
  Object.assign(state, { amount: 10, total: 1000, missing: false, readError: false, mixed: false });
  mutate.mockReset().mockResolvedValue(true);
  rpc.mockReset().mockResolvedValue({ data: "approved", error: null });
  log.mockReset(); resolve.mockReset().mockResolvedValue("unverified");
});
for (const [kind, route] of [["write-off", writeOff], ["discount", discount]] as const) {
  describe(kind, () => {
    it("refuses a request showing ten pesos whose order ids act on a thousand", async () => {
      expect((await route(request(10))).status).toBe(409);
      expect(mutate).not.toHaveBeenCalled();
      // Reading what was already paid is allowed; nothing that writes is.
      expect(rpc.mock.calls.filter(([name]) => name !== "retained_order_coverage")).toEqual([]);
    });
    it("refuses an approval whose screen showed an older amount", async () => {
      state.amount = state.total = 1000;
      expect((await route(request(10))).status).toBe(409);
      expect(mutate).not.toHaveBeenCalled();
      expect(rpc.mock.calls.filter(([name]) => name !== "retained_order_coverage")).toEqual([]);
    });
    it("requires the amount the manager saw", async () => {
      state.amount = state.total = 1000;
      expect((await route(request())).status).toBe(400);
      expect(mutate).not.toHaveBeenCalled();
    });
    it("applies a matching request in one guarded transaction", async () => {
      state.amount = state.total = 1000;
      expect((await route(request(1000))).status).toBe(200);
      expect(rpc).toHaveBeenCalledWith(kind === "discount" ? "approve_discount_request_support_v1" : "approve_write_off_request_v2", expect.objectContaining({
        p_request: "ask", p_restaurant: "r1", p_actor: "manager", p_amount: 1000,
      }));
      expect(mutate).not.toHaveBeenCalled();
    });
    it("refuses if the amount changes again before the transaction locks it", async () => {
      state.amount = state.total = 1000;
      rpc.mockResolvedValue({ data: "changed", error: null });
      expect((await route(request(1000))).status).toBe(409);
      expect(log).not.toHaveBeenCalled();
    });
    it("keeps a request pending when its orders could not be read", async () => {
      state.readError = true;
      expect((await route(request(10))).status).toBe(503);
      expect(mutate).not.toHaveBeenCalled();
      expect(rpc).not.toHaveBeenCalled();
    });
    it("still allows a manager to reject a request", async () => {
      expect((await route(request(10, false))).status).toBe(200);
      expect(mutate).not.toHaveBeenCalled();
      expect(rpc).not.toHaveBeenCalled();
    });
  });
}
it("keeps the mixed-currency approval error after the USD order is paid", async () => {
  state.mixed = true;
  const response = await discount(request(10));
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({ error: "apiErr.discountTwoCurrencies" });
  expect(rpc).not.toHaveBeenCalled();
});

it("approval request tables grant only scoped reads to authenticated clients", () => {
  const sql = readFileSync("supabase/schema.sql", "utf8");
  for (const table of ["discount_requests", "write_off_requests"]) {
    expect(sql.includes(`revoke insert, update, delete on ${table} from authenticated`)).toBe(true);
    expect(sql.includes(`grant select on ${table} to authenticated`)).toBe(true);
    expect(sql).not.toMatch(new RegExp(`on ${table} for all`));
  }
});

it("rechecks the approval amount under order and request locks", () => {
  const sql = readFileSync("supabase/schema.sql", "utf8");
  for (const name of ["approve_write_off_request_v2", "approve_discount_request_v2", "approve_discount_request_v4"]) {
    const fn = sql.split(`create or replace function public.${name}(`)[1]?.split("end; $$;")[0];
    expect(fn).toContain("v_request.amount <> p_amount");
    expect(fn).toContain("order by id for update");
    expect(fn).toContain("cardinality(v_request.order_ids)");
    expect(fn).toContain("restaurant_id = p_restaurant");
  }
});

it.each([["write-off", writeOff], ["discount", discount]] as const)("%s approval keeps its original request and amount after expiry", async (_kind, route) => {
  state.amount = state.total = 1000;
  resolve.mockResolvedValue("closed");
  rpc.mockImplementation(async (name: string) => name === "retained_order_coverage"
    ? { data: 0, error: null } : { data: rpc.mock.calls.filter(([n]) => n !== "retained_order_coverage").length > 1 ? "approved" : "paying", error: null });
  expect((await route(request(1000))).status).toBe(200);
  const attempts = rpc.mock.calls.filter(([name]) => name !== "retained_order_coverage");
  expect(attempts).toHaveLength(2); expect(attempts[1]).toEqual(attempts[0]);
  expect(resolve).toHaveBeenCalledWith("r1", { orderIds: ["o1"] });
});
