import { NextRequest } from "next/server";
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  read: vi.fn(), settle: vi.fn(), abandon: vi.fn(), settleSaldo: vi.fn(), expireSaldo: vi.fn(), enqueue: vi.fn(),
}));
vi.mock("@/lib/stripe-webhook", () => ({ readStripeEvent: mocks.read }));
vi.mock("@/lib/checkout-settle", () => ({ abandonCheckout: mocks.abandon, settleCheckout: mocks.settle }));
vi.mock("@/lib/saldo/settle-load", async importActual => ({
  ...(await importActual<typeof import("@/lib/saldo/settle-load")>()),
  settleSaldoSession: mocks.settleSaldo, expireSaldoSession: mocks.expireSaldo,
}));
vi.mock("@/lib/stripe-connect", () => ({ syncConnectAccount: vi.fn() }));
vi.mock("@/lib/refunds/provider-failure", () => ({ REFUND_FAILURE_EVENTS: new Set(), reopenFailedRefund: vi.fn() }));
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
