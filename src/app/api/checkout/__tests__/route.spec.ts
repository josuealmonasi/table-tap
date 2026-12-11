import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import type { writeOrderIntent } from "@/lib/order-intent";

/**
 * The diner's checkout, driven end to end with every step it calls replaced,
 * so each step can be made to fail at the worst moment.
 *
 * What it holds the route to: whatever the request had claimed — the coupon's
 * use, the stock, the pending order — goes back exactly once when the request
 * dies, and nothing goes back once somebody else owns it. A card order's stock
 * and coupon commit with its frozen Stripe request (`create_pay_now_order_v1`),
 * so after a definite refusal the database gives them back, and after an
 * uncertain answer recovery does.
 */

vi.mock("@/lib/i18n/server", () => ({ getLocale: async () => "es" }));

let admissionStatus = "approved";
/** No sitting open yet: the phone that opens it is let in only when told to. */
let emptyTable = false;
let admissionFullOnOpen = false;
const step = {
  intent: vi.fn<typeof writeOrderIntent>(async () => ({ orderId: "order-1", sessionId: null, table: null, total: 90 })),
  openSession: vi.fn(async (): Promise<string | null> => "sitting-1"),
  insertOrder: vi.fn(async (): Promise<{ data: { id: string } | null; error: unknown }> => ({
    data: { id: "order-1" },
    error: null,
  })),
  notify: vi.fn(async () => undefined),
  openCard: vi.fn(async (): Promise<unknown> => ({ id: "cs_1", status: "open", url: "https://stripe.test/cs_1" })),
  logCoupon: vi.fn(async () => undefined),
  /** `abandon_pay_now_order_v1`: the order, stock, coupon and fee go back together. */
  retirement: vi.fn(async () => ({ data: null, error: null })),
  /** `create_pay_now_order_v1`: the pending card order, its stock, coupon and frozen request. */
  dinerInsert: vi.fn<(args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>>(async (): Promise<{ data: unknown; error: unknown }> => {
    const r: { data: { id: string } | null; error: unknown } = await step.insertOrder();
    return { data: r.data ? { orderId: r.data.id } : null, error: r.error };
  }),
};
const dinerInsertDefault = step.dinerInsert.getMockImplementation()!;
const releaseCoupon = vi.fn<(id: string) => Promise<void>>(async () => undefined);
const releaseFee = vi.fn<(id: string | null | undefined) => Promise<void>>(async () => undefined);
const deleteOrder = vi.fn(async () => ({ error: null }));
const notices: Record<string, unknown>[] = [];
const soldOut = { item_id: "t1", name: "Taco", stock: 0, kind: "out_of_stock" as const };

const restaurant = {
  id: "r1", currency: "MXN", service_pct: 0, service_enabled: false, accepting_orders: true,
  suspended_at: null as string | null,
  closing_at: null as string | null,
  tax_pct: 16, stripe_account_id: "acct_1", stripe_charges_enabled: true, allow_pay_later: true,
  low_stock_alerts_enabled: true, low_stock_threshold: 2,
};
const coupon = {
  id: "c1", code: "TACO10", kind: "percent", value: 10, min_subtotal: 0, staff_only: false,
  max_uses: 5, uses_count: 1, active: true, starts_at: null, ends_at: null,
};
const taco = { itemId: "t1", name: "Taco", emoji: "🌮", price: 50, qty: 2, mods: {} };

vi.mock("@/lib/api-error", () => ({
  apiError: async (key: string, status: number, _vars?: unknown, extra?: Record<string, unknown>) =>
    NextResponse.json({ ...extra, error: key }, { status }),
}));
const couponLimited = vi.fn(async () => false);
const pickupLimited = vi.fn(async () => false);
/** `pickup_intake_v1`: null when the restaurant takes a pickup now. */
const pickupIntake = vi.fn(async (): Promise<{ data: unknown; error: unknown }> => ({ data: null, error: null }));
vi.mock("@/lib/rate-limit", () => ({
  isCouponGuessLimited: couponLimited,
  isPickupLimited: pickupLimited,
  pickupClientKey: (_req: unknown, restaurant: string) => `key:${restaurant}`,
  isRoomLimited: async () => false,
  isTableLimited: async () => false,
}));
vi.mock("@/lib/plan-server", () => ({
  getPlan: async () => ({ limits: { allows_deferred_payment: true, allows_dine_in: true, order_fee: 0, fee_cap: null } }),
}));
vi.mock("@/lib/checkout/orderable-now", () => ({
  orderableNow: async () => ({ closedNow: false, onOpenMenu: () => true, catalogRevision: "from-menu" }),
}));
vi.mock("@/lib/promotions-on-sale", () => ({ promotionsOnSale: async () => [] }));
vi.mock("@/lib/checkout/verified-lines", () => ({
  verifiedLines: async () => ({ ok: true, lines: [taco] }),
}));
const claimCoupon = vi.fn(async (_restaurant: string, code: unknown, _subtotal: number, reserve: boolean) => ({ coupon: code ? coupon : null, reserve }));
vi.mock("@/lib/checkout/claim-coupon", () => ({
  claimCheckoutCoupon: claimCoupon,
  logCheckoutCoupon: () => step.logCoupon(),
}));
vi.mock("@/lib/coupon-service", async (original) => ({
  ...await original<typeof import("@/lib/coupon-service")>(),
  releaseCoupon: (id: string) => releaseCoupon(id),
  toAppliedCoupon: (c: typeof coupon) => ({ code: c.code, kind: c.kind, value: c.value, minSubtotal: 0 }),
}));
vi.mock("@/lib/table-guard", () => ({ tableOf: async () => ({ id: "00000000-0000-4000-8000-0000000000f1" }) }));
vi.mock("@/lib/table-member-cookie", () => ({ memberHash: () => "hash" }));
vi.mock("@/lib/table-membership", () => ({ requestTableMember: async (...args: unknown[]) => ({
  status: args[3] && admissionFullOnOpen ? "full" : args[3] && emptyTable && args[4] === false ? "pending" : admissionStatus, sessionId: await step.openSession(), diner: "member-1",
}) }));
vi.mock("@/lib/stock-service", () => ({
  raiseStockNotifications: async () => {
    await step.notify();
    notices.push({ id: "attempt", restaurant_id: "r1", data: { itemId: "t1" } });
  },
}));
vi.mock("@/lib/checkout/app-fee", () => ({ checkoutFee: async () => ({ id: "fee-1", cents: 0 }) }));
vi.mock("@/lib/platform-fee", async original => ({
  ...await original<typeof import("@/lib/platform-fee")>(),
  releaseFee: (id: string | null | undefined) => releaseFee(id),
  feeMetadata: () => ({}),
}));
vi.mock("@/lib/stripe", () => ({ stripe: {} }));
vi.mock("@/lib/diner-checkout", () => ({ stripeLiveMode: () => false }));
vi.mock("@/lib/checkout/card-session", async original => ({
  ...await original<typeof import("@/lib/checkout/card-session")>(),
  openCardSession: () => step.openCard(),
}));
vi.mock("@/lib/checkout/cart-error", () => ({
  refuseCart: async () => NextResponse.json({ error: "cart" }, { status: 400 }),
  refuseShortStock: async () => NextResponse.json({ error: "short" }, { status: 409 }),
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    rpc: (name: string, args: Record<string, unknown>) =>
      name === "create_pay_now_order_v1" || name === "create_pickup_order_v2" ? step.dinerInsert({ ...args, rpc: name })
        : name === "pickup_intake_v1" ? pickupIntake()
        : name === "abandon_pay_now_order_v1" ? step.retirement()
        : Promise.reject(new Error(`Unexpected RPC: ${name}`)),
    from: (table: string) => {
      if (table === "notifications") {
        const filters: Record<string, unknown> = {};
        const q = {
          eq: (key: string, value: unknown) => { filters[key] = value; return q; },
          insert: async (rows: Record<string, unknown>[]) => { await step.notify(); notices.push(...rows); return { error: null }; },
          delete: () => q,
          then: (resolve: (value: unknown) => void) => {
            for (let i = notices.length - 1; i >= 0; i--) {
              if (Object.entries(filters).every(([key, value]) => key === "data->>itemId"
                ? (notices[i].data as { itemId: string }).itemId === value : notices[i][key] === value)) notices.splice(i, 1);
            }
            return Promise.resolve({ error: null }).then(resolve);
          },
        };
        return q;
      }
      if (table === "restaurants") {
        const q = { select: () => q, eq: () => q, single: async () => ({ data: restaurant, error: null }) };
        return q;
      }
      return {
        delete: () => ({ eq: () => deleteOrder() }),
      };
    },
  }),
}));
vi.mock("@/lib/order-intent", () => ({ readOrderIntent: async () => null, writeOrderIntent: step.intent }));
// No earlier attempt with this reference: retries are pinned in paynow-retry.spec.ts.
vi.mock("@/lib/checkout/paynow-retry", () => ({ resumePayNowCheckout: async () => null }));

const { POST } = await import("@/app/api/checkout/route");

function checkout(extra: Record<string, unknown> = {}) {
  return POST(
    new NextRequest("http://localhost/api/checkout", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://localhost" },
      body: JSON.stringify({
        restaurantId: "r1", tableId: "00000000-0000-4000-8000-0000000000f1", tableLabel: "4", items: [taco], couponCode: "TACO10",
        ...extra,
      }),
    }),
  );
}

const boom = () => {
  throw new Error("connection dropped");
};

beforeEach(() => {
  vi.clearAllMocks();
  restaurant.suspended_at = null;
  restaurant.closing_at = null;
  step.intent.mockImplementation(async () => ({ orderId: "order-1", sessionId: null, table: null, total: 90 }));
  notices.length = 0;
  admissionStatus = "approved";
  emptyTable = false;
  admissionFullOnOpen = false;
  step.openSession.mockImplementation(async () => "sitting-1");
  step.insertOrder.mockImplementation(async () => ({ data: { id: "order-1" }, error: null }));
  step.notify.mockImplementation(async () => undefined);
  step.openCard.mockImplementation(async () => ({ id: "cs_1", status: "open", url: "https://stripe.test/cs_1" }));
  step.logCoupon.mockImplementation(async () => undefined);
  step.retirement.mockResolvedValue({ data: null, error: null });
  step.dinerInsert.mockImplementation(dinerInsertDefault);
  pickupLimited.mockResolvedValue(false);
  pickupIntake.mockResolvedValue({ data: null, error: null });
});

it("checks the coupon budget before looking up a code and skips it without a coupon", async () => {
  couponLimited.mockResolvedValueOnce(true);
  expect((await checkout()).status).toBe(429);
  expect(claimCoupon).not.toHaveBeenCalled();
  expect((await checkout({ couponCode: undefined })).status).toBe(200);
  expect(couponLimited).toHaveBeenCalledOnce();
});

describe("a suspended restaurant", () => {
  it("refuses a new checkout before claiming stock or creating an order", async () => {
    restaurant.suspended_at = "2026-11-17T00:00:00Z";
    const response = await checkout();
    expect(response.status).toBe(409);
    expect(step.insertOrder).not.toHaveBeenCalled();
  });
});

describe("a closing restaurant", () => {
  it("refuses checkout before reserving stock or starting Stripe", async () => {
    restaurant.closing_at = "2026-11-25T06:04:00Z";
    const response = await checkout();
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "apiErr.restaurantClosing" });
    expect(step.openCard).not.toHaveBeenCalled();
  });

  it("returns the fee when closing wins the final insert; the rolled-back write kept no coupon", async () => {
    step.insertOrder.mockResolvedValueOnce({ data: null, error: { code: "PT423" } });
    const response = await checkout();
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "apiErr.restaurantClosing" });
    expect(releaseFee).toHaveBeenCalledExactlyOnceWith("fee-1");
    expect(releaseCoupon).not.toHaveBeenCalled();
    expect(step.openCard).not.toHaveBeenCalled();
  });
});

describe("M1: unpaid counter orders have a restaurant-wide ceiling", () => {
  it("answers the counter ceiling without a client reference", async () => {
    step.intent.mockResolvedValueOnce({ counterFull: true } as never);
    const response = await checkout({ tableId: null, payLater: true });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: "apiErr.counterPayLaterFull" });
    expect(step.dinerInsert).not.toHaveBeenCalled();
    expect(releaseCoupon).not.toHaveBeenCalled();
  });
  it("does not use the counter writer for card orders", async () => {
    expect((await checkout({ tableId: null })).status).toBe(200);
    expect(step.intent).not.toHaveBeenCalled();
  });
  it("keeps a committed coupon use when a reference-free pay-later reply is lost", async () => {
    step.intent.mockRejectedValueOnce(new Error("reply lost after commit"));
    expect((await checkout({ tableId: null, payLater: true })).status).toBe(500);
    expect(claimCoupon).toHaveBeenCalledWith("r1", "TACO10", 100, false);
    expect(step.intent).toHaveBeenCalledWith(expect.objectContaining({ ref: expect.stringMatching(/^[0-9a-f-]{36}$/) }),
      expect.objectContaining({ coupon: expect.objectContaining({ id: "c1", eligible_subtotal: 100 }) }));
    expect(releaseCoupon).not.toHaveBeenCalled();
    expect(step.logCoupon).not.toHaveBeenCalled();
    expect(deleteOrder).not.toHaveBeenCalled();
  });
  it("answers the atomic writer's refusal without claiming an order exists", async () => {
    step.intent.mockResolvedValueOnce({ counterFull: true } as never);
    const response = await checkout({ tableId: null, payLater: true, ref: "00000000-0000-4000-8000-0000000000f2" });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: "apiErr.counterPayLaterFull" });
    expect(step.insertOrder).not.toHaveBeenCalled();
  });
  it("passes the pay-later quote to the atomic writer and forwards a changed coupon refusal", async () => {
    step.intent.mockResolvedValueOnce({ couponReason: "limitReached", couponChanged: true } as never);
    const response = await checkout({ tableId: null, payLater: true, ref: "00000000-0000-4000-8000-0000000000f2" });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ couponReason: "changed" });
    expect(step.intent).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ coupon: {
      id: "c1", code: "TACO10", kind: "percent", value: 10, staff_only: false, min_subtotal: 0, eligible_subtotal: 100,
    } }));
    expect(step.insertOrder).not.toHaveBeenCalled();
    expect(releaseCoupon).not.toHaveBeenCalled();
  });
});

describe("a checkout that dies halfway gives back what it had claimed", () => {
  it("claims no coupon when the sitting cannot be opened", async () => {
    step.openSession.mockImplementation(async () => boom());
    const res = await checkout();
    expect(res.status).toBe(500);
    expect(releaseCoupon).not.toHaveBeenCalled();
  });

  it("returns the fee when the card write definitely rolled back", async () => {
    step.insertOrder.mockResolvedValueOnce({ data: null, error: { code: "23514", message: "constraint" } });
    expect((await checkout()).status).toBe(500);
    expect(releaseFee).toHaveBeenCalledExactlyOnceWith("fee-1");
    expect(releaseCoupon).not.toHaveBeenCalled();
    expect(step.openCard).not.toHaveBeenCalled();
  });

  it("leaves everything with recovery when the card write may have committed", async () => {
    step.insertOrder.mockImplementation(async () => boom());
    expect((await checkout()).status).toBe(500);
    expect(releaseFee).not.toHaveBeenCalled();
    expect(releaseCoupon).not.toHaveBeenCalled();
    expect(step.openCard).not.toHaveBeenCalled();
  });

  it("freezes the Stripe request with the order before Stripe is asked", async () => {
    expect((await checkout()).status).toBe(200);
    expect(step.dinerInsert.mock.invocationCallOrder[0]).toBeLessThan(step.openCard.mock.invocationCallOrder[0]);
    expect(step.dinerInsert).toHaveBeenCalledWith(expect.objectContaining({
      p_attempt: expect.objectContaining({ idempotency_key: expect.stringMatching(/^checkout-/), stripe_params: expect.any(Object) }),
      p_coupon: expect.objectContaining({ id: "c1" }),
    }));
    expect(claimCoupon).toHaveBeenCalledWith("r1", "TACO10", 100, false);
  });

  it("retires the order, stock, coupon and fee together when Stripe refuses outright (CI api gate, no Stripe key)", async () => {
    const { CardSessionRefused } = await import("@/lib/checkout/card-session");
    step.openCard.mockRejectedValue(new CardSessionRefused({ statusCode: 401, type: "StripeAuthenticationError" }));
    const res = await checkout();
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "apiErr.checkoutFailed" });
    expect(step.retirement).toHaveBeenCalledOnce();
    expect(deleteOrder).not.toHaveBeenCalled();
  });

  it("keeps a card order with recovery when Stripe's answer is unknown", async () => {
    step.openCard.mockImplementation(async () => boom());
    expect((await checkout()).status).toBe(500);
    expect(step.retirement).not.toHaveBeenCalled();
    expect(releaseFee).not.toHaveBeenCalled();
    expect(releaseCoupon).not.toHaveBeenCalled();
  });
});

describe("what is somebody else's is left alone", () => {
  it("keeps a pay-later order that the kitchen already has", async () => {
    step.notify.mockImplementation(async () => boom());
    expect((await checkout({ payLater: true })).status).toBe(500);
    expect(releaseCoupon).not.toHaveBeenCalled();
    expect(deleteOrder).not.toHaveBeenCalled();
  });

  it("gives nothing back from a checkout that worked", async () => {
    const res = await checkout();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ url: "https://stripe.test/cs_1", orderId: "order-1" });
    expect(releaseCoupon).not.toHaveBeenCalled();
  });
});


describe("admission before a new table order", () => {
  it("M2: refuses an unqueued phone at a full sitting before claiming anything", async () => {
    admissionStatus = "full";
    const response = await checkout({ payLater: true });
    expect(response.status).toBe(429);
    expect(await response.json()).toMatchObject({ error: "apiErr.tableJoinFull" });
    expect(step.insertOrder).not.toHaveBeenCalled();
    expect(releaseCoupon).not.toHaveBeenCalled();
  });
  it("M2: never reserves a deferred coupon if admission fills while the cart is priced", async () => {
    admissionFullOnOpen = true;
    expect((await checkout({ payLater: true })).status).toBe(429);
    expect(releaseCoupon).not.toHaveBeenCalled();
    expect(step.insertOrder).not.toHaveBeenCalled();
  });
  it.each(["pending", "rejected"])("does not reserve or insert food for a %s phone", async status => {
    admissionStatus = status;
    expect((await checkout({ payLater: true })).status).toBe(403);
    expect(step.insertOrder).not.toHaveBeenCalled();
    expect(step.openCard).not.toHaveBeenCalled();
    expect(releaseCoupon).not.toHaveBeenCalled();
  });
  it("keeps the first phone at an empty table ordering normally when it pays by card", async () => {
    emptyTable = true;
    expect((await checkout({})).status).not.toBe(403);
  });
  it("makes the first phone at an empty table wait for staff before an unpaid order (security sweep 2026-11-24)", async () => {
    // A saved photo of the QR must not send unpaid food to the kitchen from anywhere.
    emptyTable = true;
    expect((await checkout({ payLater: true })).status).toBe(403);
    expect(step.insertOrder).not.toHaveBeenCalled();
  });
});


it("removes only this failed card attempt's stock alert after returning its stock", async () => {
  notices.push({ id: "committed-sale", restaurant_id: "r1", data: { itemId: "t1" } },
    { id: "other-restaurant", restaurant_id: "r2", data: { itemId: "t1" } });
  step.dinerInsert.mockResolvedValueOnce({ data: { orderId: "order-1", low: [soldOut] }, error: null });
  const { CardSessionRefused } = await import("@/lib/checkout/card-session");
  step.openCard.mockRejectedValue(new CardSessionRefused({ statusCode: 400, code: "amount_too_small" }));
  expect((await checkout()).status).toBe(400);
  expect(step.retirement).toHaveBeenCalledOnce();
  expect(notices.map(n => n.id)).toEqual(["committed-sale", "other-restaurant"]);
});

it("keeps the stock alert when Stripe takes responsibility for the card order", async () => {
  step.dinerInsert.mockResolvedValueOnce({ data: { orderId: "order-1", low: [soldOut] }, error: null });
  expect((await checkout()).status).toBe(200);
  expect(notices).toHaveLength(1);
});

describe("never charges more than the diner reviewed (A2, end-to-end review)", () => {
  it("refuses a higher total with today's prices and writes nothing", async () => {
    const res = await checkout({ reviewedTotal: 0.01 });
    expect(res.status).toBe(409);
    const data = await res.json();
    expect(data.code).toBe("prices_changed");
    expect(typeof data.prices[taco.itemId]).toBe("number");
    expect(releaseCoupon).not.toHaveBeenCalled();
    expect(step.insertOrder).not.toHaveBeenCalled();
  });

  it("goes ahead at or under the total that was shown", async () => {
    const res = await checkout({ reviewedTotal: 1_000_000 });
    expect(res.status).not.toBe(409);
    expect(step.insertOrder).toHaveBeenCalled();
  });
});

describe("a diner's table order goes in under its sitting's lock (2026-11-26)", () => {
  it("passes the table member and quote revision to the deferred writer without a reference", async () => {
    expect((await checkout({ payLater: true })).status).toBe(200);
    expect(step.intent).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      dinerMember: "member-1", catalogRevision: "from-menu",
      order: expect.objectContaining({ session_id: "sitting-1", status: "received" }),
    }));
  });
  it("passes the member, sitting and quote revision to the card writer", async () => {
    expect((await checkout()).status).toBe(200);
    expect(step.dinerInsert).toHaveBeenCalledWith(expect.objectContaining({
      p_member: "member-1", p_revision: "from-menu",
      p_order: expect.objectContaining({ session_id: "sitting-1", status: "pending_payment" }),
    }));
  });
  it.each([
    ["payLaterNeedsStaff", 409, "apiErr.payLaterNeedsStaff"],
    ["sittingPayLaterFull", 409, "apiErr.tablePayLaterFull"],
    ["sittingClosed", 409, "apiErr.tableBillClosedScan"],
    ["notMember", 403, "apiErr.tableJoin"],
  ])("answers %s without unclaiming a deferred coupon", async (refusal, status, key) => {
    step.intent.mockResolvedValueOnce({ [refusal]: true } as never);
    const response = await checkout({ payLater: true });
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({ error: key });
    expect(releaseCoupon).not.toHaveBeenCalled();
    expect(step.notify).not.toHaveBeenCalled();
    expect(step.logCoupon).not.toHaveBeenCalled();
  });
  it("refuses a card order onto a just-closed sitting before Stripe is asked", async () => {
    step.dinerInsert.mockResolvedValueOnce({ data: { sittingClosed: true }, error: null });
    const response = await checkout();
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "apiErr.tableBillClosedScan" });
    expect(step.openCard).not.toHaveBeenCalled();
    expect(deleteOrder).not.toHaveBeenCalled();
    expect(releaseFee).toHaveBeenCalledExactlyOnceWith("fee-1");
  });
  it("refuses a stale card quote before opening Stripe", async () => {
    step.dinerInsert.mockResolvedValueOnce({ data: null, error: { code: "PT068" } });
    const response = await checkout();
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "apiErr.orderCatalogChanged" });
    expect(step.openCard).not.toHaveBeenCalled();
  });
});

describe("a diner's referenced table order names its member to the atomic writer (2026-11-26)", () => {
  const ref = "00000000-0000-4000-8000-0000000000f2";
  it("asks for the locked diner writer at a table and the counter writer without one", async () => {
    expect((await checkout({ payLater: true, ref })).status).toBe(200);
    expect(step.intent).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ dinerMember: "member-1" }));
    expect((await checkout({ tableId: null, payLater: true, ref })).status).toBe(200);
    expect(step.intent).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ dinerMember: undefined }));
  });
  it.each([
    ["payLaterNeedsStaff", "apiErr.payLaterNeedsStaff"],
    ["sittingPayLaterFull", "apiErr.tablePayLaterFull"],
    ["sittingClosed", "apiErr.tableBillClosedScan"],
  ])("answers %s with nothing kept and no order claimed", async (refusal, key) => {
    step.intent.mockResolvedValueOnce({ [refusal]: true } as never);
    const response = await checkout({ payLater: true, ref });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: key });
    // The writer rolled back its own stock and coupon; the route held neither.
    expect(releaseCoupon).not.toHaveBeenCalled();
    expect(step.notify).not.toHaveBeenCalled();
  });
});

describe("order ahead: a pickup is prepaid, tableless and checked twice", () => {
  const ana = { name: "  Ana   López ", email: "Ana@Example.com", phone: "+52 (55) 1234-5678" };
  const place = "0000000a-0000-4000-8000-00000000000b";
  const pickup = (extra: Record<string, unknown> = {}) =>
    checkout({ restaurantId: place, tableId: null, tableLabel: null, fulfilment: "pickup", pickup: ana, ...extra });

  it("writes it through the pickup writer with who collects it, normalized, and a frozen pickup request", async () => {
    const response = await pickup();
    expect(response.status).toBe(200);
    const args = step.dinerInsert.mock.calls[0][0] as Record<string, unknown> & {
      p_attempt: { metadata: Record<string, string>; stripe_params: { session: { cancel_url: string } } };
      p_order: Record<string, unknown>;
    };
    expect(args.rpc).toBe("create_pickup_order_v2");
    expect(args.p_pickup).toEqual({ name: "Ana López", email: "ana@example.com", phone: "+525512345678", locale: "es" });
    expect(args.p_client).toBe(`key:${place}`);
    expect(args).not.toHaveProperty("p_member");
    expect(args.p_order).toMatchObject({ table_id: null, session_id: null, customer_name: "Ana López", status: "pending_payment" });
    expect(args.p_attempt.stripe_params.session.cancel_url).toMatch(/\?cancelled=1&pickup=1$/);
    expect(pickupIntake).toHaveBeenCalledOnce();
  });

  it("keeps a dine-in or counter card order on the pay-now writer", async () => {
    expect((await checkout({ tableId: null })).status).toBe(200);
    const args = step.dinerInsert.mock.calls[0][0] as { rpc: string; p_attempt: { stripe_params: { session: { cancel_url: string } } } };
    expect(args.rpc).toBe("create_pay_now_order_v1");
    expect(args.p_attempt.stripe_params.session.cancel_url).not.toContain("pickup");
    expect(pickupIntake).not.toHaveBeenCalled();
  });

  it("refuses a pickup with a table, paid later, without a name or with a broken email, before anything is held", async () => {
    expect((await pickup({ tableId: "00000000-0000-4000-8000-0000000000f1" })).status).toBe(400);
    expect((await pickup({ payLater: true })).status).toBe(400);
    expect((await pickup({ pickup: { name: "  " } })).status).toBe(400);
    expect((await pickup({ pickup: { name: "Ana", email: "ana@" } })).status).toBe(400);
    expect((await pickup({ pickup: { name: "Ana", phone: "12" } })).status).toBe(400);
    expect((await checkout({ tableId: null, fulfilment: "delivery" })).status).toBe(400);
    expect(claimCoupon).not.toHaveBeenCalled();
    expect(step.dinerInsert).not.toHaveBeenCalled();
  });

  it("is limited per address and restaurant, refusing when the limiter says so", async () => {
    pickupLimited.mockResolvedValueOnce(true);
    expect((await pickup()).status).toBe(429);
    expect(step.dinerInsert).not.toHaveBeenCalled();
  });

  it("answers why intake is closed before claiming a coupon", async () => {
    for (const [state, status, key] of [["off", 409, "apiErr.pickupUnavailable"], ["closed", 409, "apiErr.pickupClosed"],
      ["paused", 409, "apiErr.notAccepting"]] as const) {
      pickupIntake.mockResolvedValueOnce({ data: state, error: null });
      const response = await pickup();
      expect(response.status).toBe(status);
      expect(await response.json()).toMatchObject({ error: key });
    }
    expect(claimCoupon).not.toHaveBeenCalled();
    expect(step.dinerInsert).not.toHaveBeenCalled();
  });

  it("gives the fee back when the writer refuses under its lock, and answers the refusal", async () => {
    step.dinerInsert.mockResolvedValueOnce({ data: { pickupRefused: "full" }, error: null });
    const response = await pickup();
    expect(response.status).toBe(429);
    expect(await response.json()).toMatchObject({ error: "apiErr.pickupBusy" });
    expect(releaseFee).toHaveBeenCalledExactlyOnceWith("fee-1");
    expect(step.openCard).not.toHaveBeenCalled();
  });

  it("keys a pickup on the canonical restaurant id and refuses one that is not a UUID", async () => {
    expect((await pickup({ restaurantId: place.toUpperCase() })).status).toBe(200);
    expect(pickupLimited).toHaveBeenLastCalledWith(expect.anything(), place);
    expect((step.dinerInsert.mock.calls[0][0] as { p_restaurant: string; p_client: string }))
      .toMatchObject({ p_restaurant: place, p_client: `key:${place}` });
    for (const spelling of [place.replaceAll("-", ""), `{${place}}`, "r1"]) {
      expect((await pickup({ restaurantId: spelling })).status, spelling).toBe(400);
    }
    expect(step.dinerInsert).toHaveBeenCalledOnce();
  });

  it("answers this client's own unpaid pickups", async () => {
    step.dinerInsert.mockResolvedValueOnce({ data: { pickupRefused: "client" }, error: null });
    const response = await pickup();
    expect(response.status).toBe(429);
    expect(await response.json()).toMatchObject({ error: "apiErr.pickupPending" });
  });

  it("never puts who collects it in the retry scope a waiter can read", async () => {
    await pickup({ ref: "00000000-0000-4000-8000-0000000000f3" });
    const scope = (step.dinerInsert.mock.calls[0][0] as { p_order: { request_scope: string } }).p_order.request_scope;
    const { createHash } = await import("node:crypto");
    const hashes = ["Ana López", "ana@example.com", "+525512345678", "Ana", "López"]
      .map(v => createHash("sha256").update(v).digest("hex"));
    for (const value of ["Ana", "López", "ana@example.com", "+525512345678", "5512345678", ...hashes]) {
      expect(scope).not.toContain(value);
    }
    // Two people with the same cart and ref name the same request; their own row tells them apart.
    await pickup({ ref: "00000000-0000-4000-8000-0000000000f4", pickup: { name: "Beto", phone: "5512340000" } });
    await pickup({ ref: "00000000-0000-4000-8000-0000000000f4" });
    const [, beto, ana2] = step.dinerInsert.mock.calls.map(c => (c[0] as { p_order: { request_scope: string } }).p_order.request_scope);
    expect(beto).toBe(ana2);
  });
});
