import { beforeEach, expect, it, vi } from "vitest";
import type Stripe from "stripe";
import type { CouponQuote } from "@/lib/coupon-service";

const state = vi.hoisted(() => ({ attempts: [] as Record<string, unknown>[], calls: [] as { fn: string; args: Record<string, unknown> }[], failOpen: "", splitLocked: false, verified: true }));
const record = vi.hoisted(() => vi.fn(async () => {}));
const release = vi.hoisted(() => vi.fn(async () => {}));
const resolvePages = vi.hoisted(() => vi.fn());
vi.mock("@/lib/whole-bill-pages", () => ({ resolveCheckoutPages: resolvePages }));
vi.mock("@/lib/diner-checkout", () => ({ recordDinerCheckout: record, stripeLiveMode: () => false,
  requireVerifiedCheckout: () => { if (!state.verified) throw new Error("provenance"); } }));
vi.mock("@/lib/platform-fee", () => ({ releaseFee: release, stripeRefusedOutright: (e: { statusCode?: number }) => e.statusCode === 400 }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({
  rpc: async (fn: string, args: Record<string, unknown>) => {
    state.calls.push({ fn, args });
    if (fn === "diner_bill_checkout_open_v1" && state.splitLocked) {
      return { data: null, error: { message: "checkout_split_locked", code: "P0001" } };
    }
    if (fn === "diner_checkout_open" || fn === "diner_bill_checkout_open_v1") {
      if (state.failOpen) return { error: { message: "failed", code: state.failOpen === "unknown" ? "" : state.failOpen }, data: null };
      const proposed = args.p_record as Record<string, unknown>;
      const existing = state.attempts.find(a => a.scope_key === proposed.scope_key);
      if (!existing) state.attempts.push(proposed);
      return { data: existing ?? proposed, error: null };
    }
    return { data: null, error: null };
  },
  from: () => {
    const q: Record<string, unknown> = {};
    for (const op of ["select", "eq"]) q[op] = () => q;
    q.single = q.maybeSingle = async () => ({ data: state.attempts[0] ?? null, error: null });
    return q;
  },
}) }));
const { DinerCouponChanged, DinerQuoteChanged, DinerSplitLocked, openDinerAttempt, resumeDinerAttempt, finishDinerCheckout } = await import("@/lib/diner-attempt");
const params = { mode: "payment", metadata: { restaurant_id: "r", fee_id: "fee1" }, expires_at: 12345 } as Stripe.Checkout.SessionCreateParams;
const coupon: CouponQuote = { id: "coupon1", code: "TEN", kind: "percent", value: 10, staff_only: false, min_subtotal: 100, eligible_subtotal: 100 };
const quote = { restaurantId: "r", stripeAccount: "acct", currency: "MXN", amountCents: 9000,
  orderIds: ["a"], payableIds: ["a"], scopeKey: "bill:a", entitlements: { a: 90 }, discounts: { a: 10 }, coupon, foodPrincipal: 90 };
const session = { id: "cs1", status: "open", url: "https://stripe.test/one" } as Stripe.Checkout.Session;
const create = vi.fn(async () => session);
const retrieve = vi.fn(async () => session);
const stripe = { checkout: { sessions: { create, retrieve, expire: vi.fn() } } } as unknown as Stripe;
beforeEach(() => {
  state.attempts = []; state.calls = []; state.failOpen = ""; state.splitLocked = false; state.verified = true;
  create.mockReset().mockResolvedValue(session); retrieve.mockReset().mockResolvedValue(session); record.mockClear(); release.mockClear();
  resolvePages.mockReset();
});
it("E4 freezes net entitlements and the coupon in the attempt before asking Stripe", async () => {
  await openDinerAttempt(stripe, params, quote);
  expect(state.calls[0]).toMatchObject({ fn: "diner_checkout_open", args: { p_record: {
    entitlements: { a: 90 }, order_discounts: { a: 10 }, coupon_id: "coupon1", coupon_quote: coupon, amount_cents: 9000,
  } } });
  expect(create).toHaveBeenCalledWith(params, expect.objectContaining({ idempotencyKey: state.attempts[0].idempotency_key }));
  expect(record).toHaveBeenCalled();
});
it("records the whole-bill payer before opening a payable page", async () => {
  create.mockImplementationOnce(async () => {
    expect(state.attempts[0].payer_member_id).toBe("payer");
    return session;
  });
  await openDinerAttempt(stripe, params, { ...quote, payerMemberId: "payer" });
  expect(create).toHaveBeenCalledOnce();
});
it("E8 concurrent zero-fee requests share one persisted Stripe idempotency key", async () => {
  const free = { ...params, metadata: { restaurant_id: "r" } };
  const results = await Promise.all([openDinerAttempt(stripe, free, quote), openDinerAttempt(stripe, free, quote)]);
  expect(state.attempts).toHaveLength(1);
  expect(new Set(create.mock.calls.map(c => (c as unknown as [unknown, { idempotencyKey: string }])[1].idempotencyKey)).size).toBe(1);
  expect(results.map(s => s.url)).toEqual([session.url, session.url]);
});
it("E8 a lost Stripe response retries the same amount, expiry, tip and fee", async () => {
  create.mockRejectedValueOnce(new Error("connection lost"));
  await expect(openDinerAttempt(stripe, params, quote)).rejects.toThrow("lost");
  expect(state.calls.some(c => c.fn === "finish_diner_checkout")).toBe(false);
  await resumeDinerAttempt(stripe, "r", quote.scopeKey);
  expect(create.mock.calls[0]).toEqual(create.mock.calls[1]);
  expect(release).not.toHaveBeenCalled();
});
it("E8 reuses an open session without creating a second one", async () => {
  state.attempts = [{ id: "attempt", ...quote, stripe_session_id: "cs1" }];
  expect((await resumeDinerAttempt(stripe, "r", quote.scopeKey))?.url).toBe(session.url);
  expect(create).not.toHaveBeenCalled();
  expect(retrieve).toHaveBeenCalled();
});
it.each([false, true])("E7 expiry and confirmation target only the verified attempt (%s)", async paid => {
  state.attempts = [{ id: "attempt-a" }];
  await finishDinerCheckout(session, paid);
  expect(state.calls).toEqual([{ fn: "finish_diner_checkout", args: { p_attempt: "attempt-a", p_paid: paid } }]);
});
it("E7 an unverified event cannot release a coupon", async () => {
  state.verified = false;
  await expect(finishDinerCheckout(session, false)).rejects.toThrow("provenance");
  expect(state.calls).toEqual([]);
});
it("an uncertain database commit keeps its fee counted", async () => {
  state.failOpen = "unknown";
  await expect(openDinerAttempt(stripe, params, quote)).rejects.toThrow("failed");
  expect(create).not.toHaveBeenCalled();
  expect(release).not.toHaveBeenCalled();
});
it("a SQL refusal gives back only the losing request's fee", async () => {
  state.failOpen = "P0001";
  await expect(openDinerAttempt(stripe, params, quote)).rejects.toThrow("failed");
  expect(release).toHaveBeenCalledWith("fee1");
  expect(create).not.toHaveBeenCalled();
});
it("a changed coupon releases the proposed bill fee before any Stripe call", async () => {
  state.failOpen = "PT022";
  await expect(openDinerAttempt(stripe, params, quote)).rejects.toBeInstanceOf(DinerCouponChanged);
  expect(release).toHaveBeenCalledExactlyOnceWith("fee1");
  expect(create).not.toHaveBeenCalled();
});
it("a database connection error does not prove rollback", async () => {
  state.failOpen = "08006";
  await expect(openDinerAttempt(stripe, params, quote)).rejects.toThrow("failed");
  expect(release).not.toHaveBeenCalled();
});
it("a split locked after the quote refuses the whole bill before a coupon or Stripe page is committed", async () => {
  state.splitLocked = true;
  await expect(openDinerAttempt(stripe, params, { ...quote, wholeBillSessionId: "sitting" })).rejects.toBeInstanceOf(DinerSplitLocked);
  expect(state.calls[0]).toMatchObject({ fn: "diner_bill_checkout_open_v1", args: { p_session: "sitting" } });
  expect(state.attempts).toEqual([]);
  expect(release).toHaveBeenCalledExactlyOnceWith("fee1");
  expect(create).not.toHaveBeenCalled();
});
it("E8 a confirmed expiry lets this request quote the bill again", async () => {
  state.attempts = [{ id: "attempt", stripe_session_id: "cs1" }];
  retrieve.mockResolvedValueOnce({ ...session, status: "expired", url: null });
  expect(await resumeDinerAttempt(stripe, "r", quote.scopeKey)).toBeNull();
  expect(state.calls).toContainEqual({ fn: "finish_diner_checkout", args: { p_attempt: "attempt", p_paid: false } });
});
it("E8 a retry never refreshes an uncertain attempt's frozen expiry", async () => {
  state.attempts = [{ id: "attempt", stripe_session_id: null, stripe_params: { expires_at: 1 } }];
  create.mockRejectedValueOnce(new Error("connection lost"));
  await expect(resumeDinerAttempt(stripe, "r", quote.scopeKey)).rejects.toThrow("lost");
  expect(create).toHaveBeenCalledWith({ expires_at: 1 }, expect.anything());
  expect(state.calls).toEqual([]);
});
it("refuses a different frozen quote before replaying an unbound attempt", async () => {
  state.attempts = [{ id: "attempt", stripe_session_id: null }];
  await expect(resumeDinerAttempt(stripe, "r", quote.scopeKey, () => false)).rejects.toBeInstanceOf(DinerQuoteChanged);
  expect(create).not.toHaveBeenCalled();
  expect(state.calls).toEqual([]);
});

it("refuses a differently quoted page returned by the concurrent opener", async () => {
  state.attempts = [{ id: "attempt", scope_key: quote.scopeKey, amount_cents: 8000 }];
  await expect(openDinerAttempt(stripe, params, quote, a => a.amount_cents === quote.amountCents))
    .rejects.toBeInstanceOf(DinerQuoteChanged);
  expect(create).not.toHaveBeenCalled();
  expect(release).toHaveBeenCalledExactlyOnceWith("fee1");
});

it("allows a different quote only after the bound page is verified closed", async () => {
  state.attempts = [{ id: "attempt", stripe_session_id: "cs1" }];
  resolvePages.mockResolvedValueOnce("paid").mockResolvedValueOnce("closed");
  await expect(resumeDinerAttempt(stripe, "r", quote.scopeKey, () => false)).rejects.toBeInstanceOf(DinerQuoteChanged);
  await expect(resumeDinerAttempt(stripe, "r", quote.scopeKey, () => false)).resolves.toBeNull();
  expect(resolvePages).toHaveBeenCalledWith("r", { checkoutIds: ["attempt"] });
  expect(create).not.toHaveBeenCalled();
});
it("E8 an outright initial Stripe refusal closes only its own attempt", async () => {
  create.mockRejectedValueOnce({ statusCode: 400 });
  await expect(openDinerAttempt(stripe, params, quote)).rejects.toBeDefined();
  expect(state.calls).toContainEqual({ fn: "finish_diner_checkout", args: { p_attempt: state.attempts[0].id, p_paid: false } });
});
it("E8 a refusal while reusing an attempt past Stripe's key window never releases its coupon or fee", async () => {
  state.attempts = [{ id: "older", scope_key: quote.scopeKey, stripe_session_id: null,
    stripe_params: params, idempotency_key: "persisted", created_at: new Date(Date.now() - 25 * 3600 * 1000).toISOString() }];
  create.mockRejectedValueOnce({ statusCode: 400 });
  await expect(openDinerAttempt(stripe, params, quote)).rejects.toBeDefined();
  expect(state.calls.some(c => c.fn === "finish_diner_checkout")).toBe(false);
});
