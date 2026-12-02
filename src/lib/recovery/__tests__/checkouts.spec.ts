import { beforeEach, expect, it, vi } from "vitest";
import type Stripe from "stripe";
import { fixture, old } from "./fixtures";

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
  const retrieve = vi.fn(async () => ({ id: "cs_1", ...session }));
  (f.client as unknown as { checkout: unknown }).checkout = { sessions: { retrieve } };
  // What the settle and abandon paths' finish_diner_checkout does to the row.
  const finish = (status: string) => async () => { for (const row of f.tables.diner_checkouts) row.status = status; };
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
