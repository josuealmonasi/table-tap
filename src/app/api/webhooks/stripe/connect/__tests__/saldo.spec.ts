import { NextRequest } from "next/server";
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  read: vi.fn(), settle: vi.fn(), abandon: vi.fn(), settleSaldo: vi.fn(), expireSaldo: vi.fn(), enqueue: vi.fn(),
  failSaldo: vi.fn(), reopen: vi.fn(), recordAttempt: vi.fn(), chargeRefunds: vi.fn(),
}));
vi.mock("@/lib/stripe-webhook", () => ({ readStripeEvent: mocks.read }));
vi.mock("@/lib/checkout-settle", () => ({ abandonCheckout: mocks.abandon, settleCheckout: mocks.settle }));
vi.mock("@/lib/saldo/settle-load", async importActual => ({
  ...(await importActual<typeof import("@/lib/saldo/settle-load")>()),
  settleSaldoSession: mocks.settleSaldo, expireSaldoSession: mocks.expireSaldo,
}));
vi.mock("@/lib/stripe-connect", () => ({ syncConnectAccount: vi.fn() }));
vi.mock("@/lib/refunds/provider-failure", () => ({
  REFUND_FAILURE_EVENTS: new Set(["refund.failed", "refund.updated", "charge.refund.updated"]), reopenFailedRefund: mocks.reopen,
}));
vi.mock("@/lib/saldo/refund-obligation", async importActual => ({
  ...(await importActual<typeof import("@/lib/saldo/refund-obligation")>()), failSaldoRefund: mocks.failSaldo,
}));
vi.mock("@/lib/saldo/refund-attempt", async importActual => ({
  ...(await importActual<typeof import("@/lib/saldo/refund-attempt")>()), recordRefundEvent: mocks.recordAttempt,
}));
vi.mock("@/lib/saldo/charge-refunds", () => ({ recordChargeRefunds: mocks.chargeRefunds, readQueuedCharge: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/refunds/fee-queue", () => ({ enqueueRefundFee: mocks.enqueue }));
vi.mock("@/lib/disputes/ingest", () => ({ ingestDispute: vi.fn() }));
vi.mock("@/lib/ticket-email", () => ({ drainTicketEmails: vi.fn() }));
vi.mock("next/server", async importActual => ({ ...(await importActual<typeof import("next/server")>()), after: vi.fn() }));
import { POST } from "../route";

const req = () => new NextRequest("https://test/api/webhooks/stripe/connect", { method: "POST" });
const saldo = { id: "cs_test_1", object: "checkout.session", metadata: { saldo_funding: "f", restaurant_id: "r" } };
const event = (type: string, object: unknown) => ({ type, account: "acct_venue", livemode: false, data: { object } });

beforeEach(() => {
  vi.resetAllMocks();
  process.env.STRIPE_SECRET_KEY = "sk_test_saldo";
  mocks.chargeRefunds.mockResolvedValue(false);
});

it("credits a completed top-up through the saldo path, never as an order", async () => {
  const e = event("checkout.session.completed", saldo);
  mocks.read.mockResolvedValue({ event: e });
  expect((await POST(req())).status).toBe(200);
  expect(mocks.settleSaldo).toHaveBeenCalledWith(saldo, e);
  expect(mocks.settle).not.toHaveBeenCalled();
});

it("cancels an expired top-up's reservation, never abandons an order", async () => {
  const e = event("checkout.session.expired", saldo);
  mocks.read.mockResolvedValue({ event: e });
  expect((await POST(req())).status).toBe(200);
  expect(mocks.expireSaldo).toHaveBeenCalledWith(saldo, e);
  expect(mocks.abandon).not.toHaveBeenCalled();
});

it("does not acknowledge a top-up it could not record: Stripe retries", async () => {
  mocks.read.mockResolvedValue({ event: event("checkout.session.completed", saldo) });
  mocks.settleSaldo.mockRejectedValue(new Error("database unavailable"));
  await expect(POST(req())).rejects.toThrow("database unavailable");
});

it("keeps orders on the order path", async () => {
  const order = { id: "cs_test_2", metadata: { order_id: "o1" } };
  mocks.read.mockResolvedValue({ event: event("checkout.session.completed", order) });
  expect((await POST(req())).status).toBe(200);
  expect(mocks.settle).toHaveBeenCalled();
  expect(mocks.settleSaldo).not.toHaveBeenCalled();
});

it("queues no fee reconciliation for a saldo refund", async () => {
  mocks.read.mockResolvedValue({ event: event("charge.refunded", { payment_intent: "pi_1", metadata: { saldo_funding: "f" } }) });
  expect((await POST(req())).status).toBe(200);
  expect(mocks.enqueue).not.toHaveBeenCalled();
  mocks.read.mockResolvedValue({ event: event("charge.refunded", { payment_intent: "pi_2", metadata: {} }) });
  await POST(req());
  expect(mocks.enqueue).toHaveBeenCalled();
});

it.each(["refund.failed", "refund.updated"])("sends a failed saldo refund (%s) to its obligation, not to the bills path", async type => {
  const refund = { id: "re_test_1234", object: "refund", status: "failed", amount: 50000,
    metadata: { saldo_refund_obligation: "11111111-1111-4111-8111-111111111111", saldo_funding: "f" } };
  mocks.read.mockResolvedValue({ event: event(type, refund) });
  expect((await POST(req())).status).toBe(200);
  expect(mocks.failSaldo).toHaveBeenCalledWith({}, refund, "acct_venue", false);
  expect(mocks.reopen).not.toHaveBeenCalled();
  expect(mocks.enqueue).not.toHaveBeenCalled();
});

it("keeps an order's failed refund on the bills path", async () => {
  const refund = { id: "re_test_5678", object: "refund", status: "failed", amount: 100, metadata: {} };
  mocks.read.mockResolvedValue({ event: event("refund.failed", refund) });
  await POST(req());
  expect(mocks.reopen).toHaveBeenCalledWith(refund, "acct_venue");
  expect(mocks.failSaldo).not.toHaveBeenCalled();
});

it("does not acknowledge a saldo refund failure it could not record", async () => {
  mocks.read.mockResolvedValue({ event: event("refund.failed", { id: "re_test_1234", status: "failed", amount: 1,
    metadata: { saldo_refund_obligation: "11111111-1111-4111-8111-111111111111" } }) });
  mocks.failSaldo.mockRejectedValue(new Error("database unavailable"));
  await expect(POST(req())).rejects.toThrow("database unavailable");
});

it.each(["succeeded", "failed", "pending"])("records a %s refund of a top-up on its attempt", async status => {
  const refund = { id: "re_test_1234", object: "refund", status, amount: 50000,
    metadata: { saldo_refund_attempt: "11111111-1111-4111-8111-111111111111", saldo_funding: "f" } };
  mocks.read.mockResolvedValue({ event: event("refund.updated", refund) });
  expect((await POST(req())).status).toBe(200);
  expect(mocks.recordAttempt).toHaveBeenCalledWith({}, refund, "acct_venue", false);
  expect(mocks.failSaldo).not.toHaveBeenCalled();
  expect(mocks.reopen).not.toHaveBeenCalled();
  expect(mocks.enqueue).not.toHaveBeenCalled();
});

it("does not match a refund made by hand in Stripe's dashboard to a saldo refund", async () => {
  mocks.read.mockResolvedValue({ event: event("refund.updated", { id: "re_test_1", status: "succeeded", metadata: {} }) });
  expect((await POST(req())).status).toBe(200);
  expect(mocks.recordAttempt).not.toHaveBeenCalled();
  expect(mocks.failSaldo).not.toHaveBeenCalled();
});

it.each(["refund.created", "refund.updated", "refund.failed", "charge.refund.updated", "charge.refunded"])(
  "reads a top-up's charge for a refund made by hand (%s), and leaves the order paths alone", async type => {
    const object = { id: "re_test_1", status: "succeeded", payment_intent: "pi_1", metadata: {} };
    mocks.chargeRefunds.mockResolvedValue(true);
    mocks.read.mockResolvedValue({ event: event(type, object) });
    expect((await POST(req())).status).toBe(200);
    expect(mocks.chargeRefunds).toHaveBeenCalledWith({}, object, "acct_venue", false);
    for (const other of [mocks.reopen, mocks.enqueue, mocks.failSaldo, mocks.recordAttempt]) expect(other).not.toHaveBeenCalled();
  });

it("records a refund that says it is ours first, then reads its charge: the name can be forged", async () => {
  for (const key of ["saldo_refund_attempt", "saldo_refund_obligation"]) {
    mocks.read.mockResolvedValue({ event: event("refund.updated", { id: "re_1", status: "succeeded", payment_intent: "pi_1",
      metadata: { [key]: "11111111-1111-4111-8111-111111111111", saldo_funding: "f" } }) });
    expect((await POST(req())).status).toBe(200);
  }
  expect(mocks.chargeRefunds).toHaveBeenCalledTimes(2);
  expect(mocks.recordAttempt.mock.invocationCallOrder[0]).toBeLessThan(mocks.chargeRefunds.mock.invocationCallOrder[0]);
  expect(mocks.failSaldo.mock.invocationCallOrder[0]).toBeLessThan(mocks.chargeRefunds.mock.invocationCallOrder[1]);
});

it("does not acknowledge a dashboard refund it could not queue", async () => {
  mocks.read.mockResolvedValue({ event: event("refund.updated", { id: "re_1", status: "succeeded", payment_intent: "pi_1", metadata: {} }) });
  mocks.chargeRefunds.mockRejectedValue(new Error("database unavailable"));
  await expect(POST(req())).rejects.toThrow("database unavailable");
});
