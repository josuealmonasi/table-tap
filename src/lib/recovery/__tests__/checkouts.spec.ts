import { beforeEach, expect, it, vi } from "vitest";
import Stripe from "stripe";
import { fixture, old } from "./fixtures";
import { checkoutWriteError } from "../evidence-error";

// 2026-12-01: ORD-F4CF was paid on Stripe (session complete, paid) while
// production had received no Connect webhook, so it stayed pending_payment.
const { settle, abandon } = vi.hoisted(() => ({ settle: vi.fn(), abandon: vi.fn() }));
vi.mock("@/lib/checkout-settle", () => ({ settleCheckout: settle, abandonCheckout: abandon }));
vi.mock("@/lib/diner-checkout", () => ({ stripeLiveMode: () => false }));
beforeEach(() => { vi.clearAllMocks(); });

const open = (extra: object = {}) => ({ id: "attempt", restaurant_id: "r1", created_at: old, status: "open", livemode: false,
  stripe_session_id: "cs_1", stripe_account_id: "acct_r1", ...extra });

function setup(rows: object[], session: Partial<Stripe.Checkout.Session>) {
  const f = fixture();
  f.tables.diner_checkouts = rows as never[];
  const retrieve = vi.fn(async (id: string) => ({ id, ...session }));
  (f.client as unknown as { checkout: unknown }).checkout = { sessions: { retrieve } };
  // What the settle and abandon paths' finish_diner_checkout does to the row.
  const finish = (status: string) => async ({ id }: { id: string }) => {
    for (const row of f.tables.diner_checkouts) if (row.stripe_session_id === id) row.status = status;
  };
  settle.mockImplementation(finish("paid"));
  abandon.mockImplementation(finish("expired"));
  return { f, retrieve };
}

it("settles a paid session the webhook never delivered, through the webhook's own verified path", async () => {
  const { recoverCheckouts } = await import("../checkouts");
  const { f, retrieve } = setup([open()], { status: "complete", payment_status: "paid" });
  expect(await recoverCheckouts(f.context)).toMatchObject({ done: 1, pending: 0, failed: 0 });
  expect(retrieve).toHaveBeenCalledWith("cs_1", {}, { stripeAccount: "acct_r1" });
  expect(settle).toHaveBeenCalledWith(expect.objectContaining({ id: "cs_1" }), { account: "acct_r1", livemode: false });
  expect(abandon).not.toHaveBeenCalled();
  // Run again, as the cron does, or as a late webhook would: nothing is left to do.
  expect(await recoverCheckouts(f.context)).toMatchObject({ done: 0, pending: 0, failed: 0 });
  expect(retrieve).toHaveBeenCalledOnce();
});

it("abandons an expired session the way the expiry webhook does", async () => {
  const { recoverCheckouts } = await import("../checkouts");
  const { f } = setup([open()], { status: "expired", payment_status: "unpaid" });
  expect(await recoverCheckouts(f.context)).toMatchObject({ done: 1, pending: 0 });
  expect(abandon).toHaveBeenCalledWith(expect.objectContaining({ id: "cs_1" }), { account: "acct_r1", livemode: false });
  expect(settle).not.toHaveBeenCalled();
});

it.each([
  ["still open on Stripe", { status: "open", payment_status: "unpaid" }],
  ["complete but not yet paid", { status: "complete", payment_status: "unpaid" }],
] as const)("leaves a session %s for the next run", async (_, session) => {
  const { recoverCheckouts } = await import("../checkouts");
  const { f } = setup([open()], session as Partial<Stripe.Checkout.Session>);
  expect(await recoverCheckouts(f.context)).toMatchObject({ done: 0, pending: 1, failed: 0 });
  expect(settle).not.toHaveBeenCalled();
  expect(abandon).not.toHaveBeenCalled();
});

it("leaves the webhook its head start, and skips finished, unbound or other-mode checkouts", async () => {
  const { recoverCheckouts } = await import("../checkouts");
  const { f, retrieve } = setup([
    open({ id: "fresh", created_at: new Date().toISOString() }),
    open({ id: "paid", status: "paid" }),
    open({ id: "unbound", stripe_session_id: null }),
    open({ id: "live", livemode: true }),
  ], { status: "complete", payment_status: "paid" });
  expect(await recoverCheckouts(f.context)).toMatchObject({ done: 0, pending: 0, failed: 0 });
  expect(retrieve).not.toHaveBeenCalled();
});

it("counts a failed Stripe read or a refused provenance as failed and keeps going", async () => {
  const { recoverCheckouts } = await import("../checkouts");
  const { f, retrieve } = setup([open({ id: "a", stripe_session_id: "cs_a" }), open({ id: "b", stripe_session_id: "cs_b" })],
    { status: "complete", payment_status: "paid" });
  retrieve.mockRejectedValueOnce(new Error("Stripe unavailable"));
  settle.mockRejectedValueOnce(new Error("Checkout provenance does not match"));
  expect(await recoverCheckouts(f.context)).toMatchObject({ done: 0, failed: 2, pending: 2 });
});

it("uses the same settlement path for a no-cost session when Stripe's webhook never arrived", async () => {
  const { recoverCheckouts } = await import("../checkouts");
  const { f } = setup([open()], {
    status: "complete", payment_status: "no_payment_required", amount_total: 0,
    payment_intent: null, metadata: { order_id: "order" },
  });
  expect(await recoverCheckouts(f.context)).toMatchObject({ done: 1, pending: 0, failed: 0 });
  expect(settle).toHaveBeenCalledOnce();
});

it.each([
  ["connection timeout", new Stripe.errors.StripeConnectionError({ type: "api_error", message: "Request timed out" })],
  ["rate limit", new Stripe.errors.StripeRateLimitError({ type: "rate_limit_error", statusCode: 429 })],
  ["Stripe server error", new Stripe.errors.StripeAPIError({ type: "api_error", statusCode: 503 })],
  ["invalid request with a 429", new Stripe.errors.StripeInvalidRequestError({ type: "invalid_request_error", statusCode: 429 })],
  ["invalid request with a 500", new Stripe.errors.StripeInvalidRequestError({ type: "invalid_request_error", statusCode: 500 })],
  ["database error", new Error("Could not read checkout provenance: connection lost")],
] as const)("settles a paid checkout after three failures from a %s", async (label, error) => {
  const { recoverCheckouts } = await import("../checkouts");
  const row = open();
  const { f, retrieve } = setup([row], { status: "complete", payment_status: "paid" });
  const fail = label === "database error" ? settle : retrieve;
  for (let run = 0; run < 3; run++) {
    fail.mockRejectedValueOnce(error);
    expect(await recoverCheckouts(f.context)).toMatchObject({ done: 0, pending: 1, failed: 1, needs_review: 0 });
    expect(row).not.toHaveProperty("recovery_failures");
  }
  expect(await recoverCheckouts(f.context)).toMatchObject({ done: 1, pending: 0, failed: 0, needs_review: 0 });
  expect(row.status).toBe("paid");
});

it("keeps a paid checkout eligible after retryable invalid Stripe requests", async () => {
  const { recoverCheckouts } = await import("../checkouts");
  const row = open({ recovery_failures: 2 });
  const { f, retrieve } = setup([row], { status: "complete", payment_status: "paid" });
  for (const retryable of [
    { statusCode: 409 },
    { statusCode: 400, code: "idempotency_key_in_use" },
    { statusCode: 400, headers: { "stripe-should-retry": "true" } },
  ]) {
    retrieve.mockRejectedValueOnce(new Stripe.errors.StripeInvalidRequestError({ type: "invalid_request_error", ...retryable }));
    expect(await recoverCheckouts(f.context)).toMatchObject({ done: 0, pending: 1, failed: 1, needs_review: 0 });
    expect(row).toMatchObject({ recovery_failures: 2 });
  }
  expect(await recoverCheckouts(f.context)).toMatchObject({ done: 1, pending: 0, failed: 0, needs_review: 0 });
});

it("sets aside a third invalid Stripe request while keeping an earlier review visible", async () => {
  const { recoverCheckouts } = await import("../checkouts");
  const row = open({ recovery_failures: 2 });
  const flagged = open({ id: "flagged", stripe_session_id: "cs_flagged", recovery_failures: 3 });
  const { f, retrieve } = setup([row, flagged], { status: "complete", payment_status: "paid" });
  retrieve.mockRejectedValueOnce(new Stripe.errors.StripeConnectionError({ type: "api_error", message: "Request timed out" }));
  expect(await recoverCheckouts(f.context)).toMatchObject({ pending: 1, failed: 1, needs_review: 1 });
  expect(row).toMatchObject({ recovery_failures: 2 });

  retrieve.mockRejectedValueOnce(new Stripe.errors.StripeInvalidRequestError({ type: "invalid_request_error", statusCode: 404 }));
  expect(await recoverCheckouts(f.context)).toMatchObject({ pending: 0, needs_review: 2 });
  expect(row).toMatchObject({ recovery_failures: 3 });
  expect(await recoverCheckouts(f.context)).toMatchObject({ pending: 0, failed: 0, needs_review: 2 });
  expect(retrieve).toHaveBeenCalledTimes(2);
});

it("sets aside a third provenance refusal while a checkout with an interrupted streak settles", async () => {
  const { recoverCheckouts } = await import("../checkouts");
  const stuck = open({ id: "stuck", stripe_session_id: "cs_stuck" });
  const recovering = open({ id: "recovering", stripe_session_id: "cs_recovering", recovery_failures: 1 });
  const { f, retrieve } = setup([stuck, recovering], { status: "complete", payment_status: "paid" });
  let run = 1;
  retrieve.mockImplementation(async id => {
    if (id === "cs_recovering" && run === 1) throw new Error("Stripe unavailable");
    if (id === "cs_recovering" && run === 2) return { id, status: "open", payment_status: "unpaid" };
    return { id, status: "complete", payment_status: "paid" };
  });
  settle.mockImplementation(async ({ id }) => {
    if (id === "cs_stuck") throw checkoutWriteError("Could not settle single card order", {
      code: "P0001", message: "checkout_provenance_changed",
    });
    recovering.status = "paid";
  });

  expect(await recoverCheckouts(f.context)).toMatchObject({ done: 0, pending: 2, failed: 2, needs_review: 0 });
  run++;
  expect(await recoverCheckouts(f.context)).toMatchObject({ done: 0, pending: 2, failed: 1, needs_review: 0 });
  expect(recovering).toMatchObject({ recovery_failures: null });
  run++;
  expect(await recoverCheckouts(f.context)).toMatchObject({ done: 1, pending: 0, failed: 0, needs_review: 1 });
  expect(stuck).toMatchObject({ status: "open", recovery_failures: 3 });
  expect(recovering.status).toBe("paid");
  expect(await recoverCheckouts(f.context)).toMatchObject({ done: 0, pending: 0, failed: 0, needs_review: 1 });
  expect(retrieve.mock.calls.map(([id]) => id).filter(id => id === "cs_stuck")).toHaveLength(3);
});
