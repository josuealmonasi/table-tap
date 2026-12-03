import { beforeEach, expect, it, vi } from "vitest";
import Stripe from "stripe";
import { fixture } from "./fixtures";
import { CardSessionRefused } from "@/lib/checkout/card-session";

const { open, retire, list } = vi.hoisted(() => ({ open: vi.fn(), retire: vi.fn(), list: vi.fn() }));
vi.mock("@/lib/checkout/card-session", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/checkout/card-session")>(), openCardSession: open,
}));
vi.mock("@/lib/checkout/paynow-attempt", () => ({ retirePayNowAttempt: retire }));
const { recoverCardOpenings } = await import("../card-openings");

function setup(expires: number, ageHours = 1) {
  const f = fixture();
  const opening = {
    id: "order", restaurant_id: "restaurant", stripe_account_id: "acct_frozen", livemode: false,
    created_at: new Date(Date.now() - ageHours * 3600_000).toISOString(), status: "open",
    stripe_session_id: null, idempotency_key: "checkout-order",
    stripe_params: { session: { expires_at: expires, metadata: { order_id: "order" } }, discount: null },
  };
  f.tables.diner_checkouts = [opening];
  Object.assign(f.client, { checkout: { sessions: { list } } });
  retire.mockImplementation(async () => { opening.status = "expired"; });
  return { opening, f };
}
const nowSeconds = () => Math.floor(Date.now() / 1000);

beforeEach(() => {
  vi.resetAllMocks();
  list.mockImplementation(async function* () {});
});

it("replays the original opening when a checkout might have been created before the worker stopped", async () => {
  const { opening, f } = setup(nowSeconds() + 35 * 60, 0.1);
  open.mockImplementation(async () => { Object.assign(opening, { stripe_session_id: "saved" }); });
  expect(await recoverCardOpenings(f.context, new Date().toISOString(), false)).toMatchObject({ pending: 0, failed: 0 });
  expect(open).toHaveBeenCalledWith(f.client, opening);
  expect(list).not.toHaveBeenCalled();
  expect(retire).not.toHaveBeenCalled();
});

it("returns stock only after the frozen expiry and a complete provider listing with no matching page", async () => {
  const { opening, f } = setup(nowSeconds() - 60);
  open.mockRejectedValue(new Error("Unknown Stripe result"));
  expect(await recoverCardOpenings(f.context, new Date().toISOString(), false)).toMatchObject({ done: 1, pending: 0 });
  expect(list).toHaveBeenCalledWith(expect.objectContaining({
    created: expect.objectContaining({ lte: opening.stripe_params.session.expires_at }),
  }), { stripeAccount: "acct_frozen" });
  expect(retire).toHaveBeenCalledExactlyOnceWith("order", "order", null);
});

it("preserves stock when metadata finds a possibly paid provider page and the cached key can no longer authenticate it", async () => {
  const { f } = setup(nowSeconds() - 60, 25);
  list.mockImplementation(async function* () { yield { metadata: { order_id: "order" }, status: "complete", payment_status: "paid" }; });
  expect(await recoverCardOpenings(f.context, new Date().toISOString(), false)).toMatchObject({ done: 0, pending: 1 });
  expect(open).not.toHaveBeenCalled();
  expect(retire).not.toHaveBeenCalled();
});

it("retires an unbound opening with only expired unpaid pages after the idempotency window", async () => {
  const { f } = setup(nowSeconds() - 60, 25);
  list.mockImplementation(async function* () {
    yield { metadata: { order_id: "order" }, status: "expired", payment_status: "unpaid" };
  });
  expect(await recoverCardOpenings(f.context, new Date().toISOString(), false)).toMatchObject({ done: 1, pending: 0 });
  expect(open).not.toHaveBeenCalled();
  expect(retire).toHaveBeenCalledExactlyOnceWith("order", "order", null);
});

it("preserves stock if Stripe's listing fails before proving there is no payable page", async () => {
  const { f } = setup(nowSeconds() - 60);
  open.mockRejectedValue(new Error("Unknown Stripe result"));
  list.mockImplementation(async function* () { throw new Error("Stripe listing failed"); });
  expect(await recoverCardOpenings(f.context, new Date().toISOString(), false)).toMatchObject({ failed: 1, pending: 1 });
  expect(retire).not.toHaveBeenCalled();
});

it("waits for the frozen expiry when a late replay is refused for expiring in under 30 minutes", async () => {
  const { f } = setup(nowSeconds() + 10 * 60, 0.5);
  open.mockRejectedValue(new Error("expires_at must be at least 30 minutes ahead"));
  expect(await recoverCardOpenings(f.context, new Date().toISOString(), false)).toMatchObject({ failed: 0, pending: 1, done: 0 });
  expect(list).not.toHaveBeenCalled();
  expect(retire).not.toHaveBeenCalled();
});

it("counts a permanent Stripe refusal even when opening the page wrapped the error", async () => {
  const { opening, f } = setup(nowSeconds() + 35 * 60, 0.1);
  open.mockRejectedValue(new CardSessionRefused(new Stripe.errors.StripeInvalidRequestError({
    type: "invalid_request_error", statusCode: 400,
  })));
  expect(await recoverCardOpenings(f.context, new Date().toISOString(), false)).toMatchObject({ failed: 1, pending: 1 });
  expect(opening).toMatchObject({ recovery_failures: 1 });
  expect(retire).not.toHaveBeenCalled();
});
