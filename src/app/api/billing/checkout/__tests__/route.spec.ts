import { beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { POST } from "../route";

const mocks = vi.hoisted(() => {
  const db = { from: vi.fn(), rpc: vi.fn() };
  return {
    actingOwner: vi.fn(), createAdminClient: vi.fn(() => db), db,
    upsert: vi.fn(), createPrice: vi.fn(), createSession: vi.fn(), createCustomer: vi.fn(),
    listSessions: vi.fn(), listSubscriptions: vi.fn(),
  };
});

vi.mock("@/lib/api-guard", () => ({ actingOwner: mocks.actingOwner }));
vi.mock("@/lib/api-error", () => ({
  apiError: async (error: string, status: number) => Response.json({ error }, { status }),
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: mocks.createAdminClient }));
vi.mock("@/lib/stripe", () => ({ stripe: {
  prices: { create: mocks.createPrice },
  customers: { create: mocks.createCustomer },
  checkout: { sessions: { create: mocks.createSession, list: mocks.listSessions } },
  subscriptions: { list: mocks.listSubscriptions },
} }));
vi.mock("@/lib/plan-server", () => ({
  allPlans: async () => [
    { plan: "servicio", monthly_price: 699 },
    { plan: "casa", monthly_price: 1499 },
  ],
  foundersTaken: async () => 0,
}));

const owner = { restaurantId: "r1", email: "owner@example.com" };
const sessionUrl = "https://checkout.stripe.test/self-service";
const post = (plan: string) => POST(new NextRequest("https://tabletap.test/api/billing/checkout", {
  method: "POST",
  body: JSON.stringify({ plan, founding: true, shownCents: 149900, price: "price_client_supplied" }),
}));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.actingOwner.mockResolvedValue(owner);
  mocks.db.rpc.mockResolvedValue({ data: true, error: null });
  const rows: Record<string, object> = {
    restaurants: { plan: "carta", plan_status: "active", stripe_customer_id: "cus_owner", stripe_subscription_id: null },
    restaurant_billing_operations: { state: {} },
    restaurant_subscription_prices: { plan: "casa" },
  };
  mocks.db.from.mockImplementation((table: string) => ({
    select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: rows[table], error: null }) }) }),
    upsert: mocks.upsert,
  }));
  mocks.upsert.mockResolvedValue({ error: null });
  mocks.listSessions.mockResolvedValue({ data: [], has_more: false });
  mocks.listSubscriptions.mockResolvedValue({ data: [], has_more: false });
  mocks.createPrice.mockResolvedValue({ id: "price_casa" });
  mocks.createSession.mockResolvedValue({ id: "cs_casa", url: sessionUrl });
});

function expectBillingSkipped() {
  expect(mocks.createAdminClient).not.toHaveBeenCalled();
  expect(mocks.listSessions).not.toHaveBeenCalled();
  expect(mocks.listSubscriptions).not.toHaveBeenCalled();
  expect(mocks.createCustomer).not.toHaveBeenCalled();
  expect(mocks.createPrice).not.toHaveBeenCalled();
  expect(mocks.createSession).not.toHaveBeenCalled();
}

it("starts subscription checkout with the selected plan's server-side monthly price", async () => {
  const res = await post("casa");

  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ url: sessionUrl });
  expect(mocks.createPrice).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    currency: "mxn", unit_amount: 149900, recurring: { interval: "month" },
  }), expect.anything());
  expect(mocks.upsert).toHaveBeenCalledExactlyOnceWith({
    price_id: "price_casa", plan: "casa",
  }, expect.anything());
  expect(mocks.createSession).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    mode: "subscription", customer: "cus_owner",
    line_items: [{ price: "price_casa", quantity: 1 }],
  }), expect.anything());
});

it.each(["grupo", "carta"])("refuses the %s plan before accessing billing", async (plan) => {
  const res = await post(plan);

  expect(res.status).toBe(400);
  expect(await res.json()).toEqual({ error: "apiErr.pickPlan" });
  expectBillingSkipped();
});

it("refuses a non-owner before accessing billing", async () => {
  mocks.actingOwner.mockResolvedValue(null);

  const res = await post("casa");

  expect(res.status).toBe(403);
  expect(await res.json()).toEqual({ error: "apiErr.forbidden" });
  expectBillingSkipped();
});
