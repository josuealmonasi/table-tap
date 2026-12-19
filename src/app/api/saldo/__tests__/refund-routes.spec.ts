import { NextRequest } from "next/server";
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ manager: vi.fn(), limited: vi.fn(), refund: vi.fn(), settle: vi.fn(), send: vi.fn() }));
vi.mock("@/lib/api-guard", () => ({ actingManagerWithRestaurant: mocks.manager }));
vi.mock("@/lib/rate-limit", () => ({ isRateLimited: mocks.limited }));
vi.mock("@/lib/saldo/refunds", () => ({ refundLoad: mocks.refund, settleRefund: mocks.settle }));
vi.mock("@/lib/saldo/refund-attempt", () => ({ sendAfterDecision: mocks.send }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/api-error", async () => {
  const { NextResponse } = await import("next/server");
  return { apiError: async (key: string, status: number, _v?: unknown, extra?: object) => NextResponse.json({ error: key, ...extra }, { status }) };
});
import { SALDO_REFUSALS } from "@/lib/saldo/refusal";
import { refundRefusal } from "@/lib/saldo/route-refusal";
import { POST as refund } from "../refund/route";
import { POST as settle } from "../refund/settle/route";

const ID = "11111111-1111-4111-8111-111111111111";
const KEY = "refund-key-0001";
const post = (route: typeof refund, body: unknown) =>
  route(new NextRequest("https://test/api/saldo/refund", { method: "POST", body: JSON.stringify(body) }));
const give = { fundingId: ID, amountCents: 5000, key: KEY };
const decision = { kind: "obligation", id: ID, action: "cash", key: KEY };
const done = { kind: "refund", id: ID, amount_cents: 5000, replayed: false, attempt_id: "a", status: "pending" };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.manager.mockResolvedValue({ actor: { restaurantId: "r", email: "m@x" }, restaurant: {}, userId: "u" });
  mocks.limited.mockResolvedValue(false);
  mocks.refund.mockResolvedValue({ ok: true, data: done });
  mocks.settle.mockResolvedValue({ ok: true, data: done });
  mocks.send.mockResolvedValue("succeeded");
});

it("debits first, then sends, and answers where the refund stands", async () => {
  const res = await post(refund, give);
  expect([res.status, await res.json()]).toEqual([200, { refundId: ID, status: "succeeded", amountCents: 5000, replayed: false }]);
  expect(mocks.refund).toHaveBeenCalledWith({}, "r", ID, 5000, null, "u", KEY);
  expect(mocks.send).toHaveBeenCalledWith({}, "r", done);
  expect(mocks.refund.mock.invocationCallOrder[0]).toBeLessThan(mocks.send.mock.invocationCallOrder[0]);
});

it("settles a failed refund the way the manager chose", async () => {
  expect((await post(settle, { ...decision, action: "terminal", terminalRef: "RETURN-1" })).status).toBe(200);
  expect(mocks.settle).toHaveBeenCalledWith({}, "r", { kind: "obligation", id: ID }, "terminal", "RETURN-1", "u", KEY);
});

it.each([["refund", refund, give], ["settle", settle, decision]])("%s: refuses before touching the books", async (_name, route, body) => {
  mocks.manager.mockResolvedValueOnce(null);
  expect((await post(route, body)).status).toBe(403);
  mocks.limited.mockResolvedValueOnce(true);
  expect((await post(route, body)).status).toBe(429);
  expect(mocks.limited.mock.calls[0][3]).toBe("refuse");
  expect((await post(route, { ...body, key: "x" })).status).toBe(400);
  expect((await post(route, { ...body, terminalRef: 7 })).status).toBe(400);
  expect(mocks.refund).not.toHaveBeenCalled();
  expect(mocks.settle).not.toHaveBeenCalled();
});

it.each([0, -1, 10.5, "5000", null])("refuses %s as an amount", async amountCents => {
  expect(await (await post(refund, { ...give, amountCents })).json()).toMatchObject({ refusal: "amount" });
});

it("refuses a top-up, a refund or an action it does not know", async () => {
  expect((await post(refund, { ...give, fundingId: "x" })).status).toBe(404);
  expect((await post(settle, { ...decision, kind: "order" })).status).toBe(404);
  expect(await (await post(settle, { ...decision, action: "forget" })).json()).toMatchObject({ refusal: "refund_action" });
});

it("answers the SQL's refusal by name and sends nothing", async () => {
  mocks.settle.mockResolvedValueOnce({ ok: false, refusal: "refund_unknown", error: "x" });
  const res = await post(settle, decision);
  expect([res.status, await res.json()]).toEqual([409, { error: "apiErr.saldoRefundUnknown", refusal: "refund_unknown" }]);
  expect(mocks.send).not.toHaveBeenCalled();
});

it("has copy for every refusal a refund can meet", async () => {
  for (const refusal of SALDO_REFUSALS.filter(r => r.startsWith("refund_") && !["refund_mismatch", "refund_attempt"].includes(r))) {
    expect((await (await refundRefusal(refusal)).json()).error, refusal).not.toBe("apiErr.saldoRefundFailed");
  }
});
