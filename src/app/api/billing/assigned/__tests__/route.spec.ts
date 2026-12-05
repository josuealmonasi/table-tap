import { beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { GET } from "../route";

const mocks = vi.hoisted(() => {
  const db = { from: vi.fn(), rpc: vi.fn() };
  return {
    actingOwner: vi.fn(), createAdminClient: vi.fn(() => db), db,
    update: vi.fn(), upsert: vi.fn(),
    createCustomer: vi.fn(), createSession: vi.fn(), createPrice: vi.fn(),
    listSessions: vi.fn(), listSubscriptions: vi.fn(), expireSession: vi.fn(),
  };
});

vi.mock("@/lib/api-guard", () => ({ actingOwner: mocks.actingOwner }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: mocks.createAdminClient }));
vi.mock("@/lib/stripe", () => ({ stripe: {
  customers: { create: mocks.createCustomer },
  checkout: { sessions: {
    create: mocks.createSession, list: mocks.listSessions, expire: mocks.expireSession,
  } },
  subscriptions: { list: mocks.listSubscriptions },
  prices: { create: mocks.createPrice },
} }));
vi.mock("@/lib/plan-server", () => ({
  allPlans: async () => [{ plan: "grupo", monthly_price: 2999 }],
  foundersTaken: async () => 0,
}));

const origin = "https://tabletap.test";
const assignmentId = "6f1c2c1e-1111-4111-8111-111111111111";
const assignedPath = `/api/billing/assigned?plan=grupo&a=${assignmentId}`;
const sessionUrl = "https://checkout.stripe.test/assigned";
const owner = { restaurantId: "r1", email: "owner@example.com" };
const get = () => GET(new NextRequest(`${origin}${assignedPath}`));

let restaurant: {
  plan: string;
  plan_status: string;
  tier_assignment_id: string;
  trial_ends_at: string;
  stripe_customer_id: string;
  stripe_subscription_id: null;
};

beforeEach(() => {
  vi.clearAllMocks();
  restaurant = {
    plan: "grupo", plan_status: "trialing", tier_assignment_id: assignmentId,
    trial_ends_at: new Date(Date.now() + 3_600_000).toISOString(),
    stripe_customer_id: "cus_owner", stripe_subscription_id: null,
  };
  mocks.actingOwner.mockResolvedValue(owner);
  mocks.db.rpc.mockResolvedValue({ data: true, error: null });
  const rows: Record<string, object> = {
    restaurants: restaurant,
    restaurant_billing_operations: { state: {} },
    restaurant_subscription_prices: { plan: "grupo" },
  };
  mocks.db.from.mockImplementation((table: string) => ({
    select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: rows[table], error: null }) }) }),
    update: mocks.update,
    upsert: mocks.upsert,
  }));
  mocks.upsert.mockResolvedValue({ error: null });
  mocks.listSessions.mockResolvedValue({ data: [], has_more: false });
  mocks.listSubscriptions.mockResolvedValue({ data: [], has_more: false });
  mocks.createPrice.mockResolvedValue({ id: "price_grupo" });
  mocks.createSession.mockResolvedValue({ id: "cs_assigned", url: sessionUrl });
});

it("redirects to Stripe Checkout for the current assignment and binds it to the pay-by time", async () => {
  const res = await get();

  expect(res.status).toBe(303);
  expect(res.headers.get("location")).toBe(sessionUrl);
  const metadata = { restaurant_id: owner.restaurantId, plan: "grupo", tier_assignment_id: assignmentId };
  expect(mocks.createSession).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    customer: "cus_owner",
    expires_at: Math.floor(Date.parse(restaurant.trial_ends_at) / 1000),
    line_items: [{ price: "price_grupo", quantity: 1 }],
    metadata,
    subscription_data: { metadata },
  }), expect.anything());
});

it.each(["replaced", "expired"])("redirects a %s assignment to the Plan screen", async (scenario) => {
  if (scenario === "replaced") restaurant.tier_assignment_id = "6f1c2c1e-2222-4222-8222-222222222222";
  else restaurant.trial_ends_at = new Date(Date.now() - 60_000).toISOString();
  mocks.listSessions.mockResolvedValue({
    data: [{ id: "cs_open", mode: "subscription", metadata: { plan: "casa" } }],
    has_more: false,
  });

  const res = await get();

  expect(res.status).toBe(303);
  expect(res.headers.get("location")).toBe(`${origin}/dashboard/plan`);
  // The stale link is checked after billing reconciliation under the lock.
  expect(mocks.db.rpc.mock.calls.map(([name]) => name)).toEqual([
    "claim_restaurant_billing", "record_restaurant_billing", "release_restaurant_billing",
  ]);
  expect(mocks.update).not.toHaveBeenCalled();
  expect(mocks.upsert).not.toHaveBeenCalled();
  expect(mocks.createCustomer).not.toHaveBeenCalled();
  expect(mocks.createPrice).not.toHaveBeenCalled();
  expect(mocks.createSession).not.toHaveBeenCalled();
  expect(mocks.expireSession).not.toHaveBeenCalled();
});

it("sends a non-owner to login with the original assignment link and skips billing", async () => {
  mocks.actingOwner.mockResolvedValue(null);

  const res = await get();

  expect(res.status).toBe(303);
  const location = new URL(res.headers.get("location")!);
  expect(location.origin).toBe(origin);
  expect(location.pathname).toBe("/login");
  expect(location.searchParams.get("next")).toBe(assignedPath);
  expect(mocks.createAdminClient).not.toHaveBeenCalled();
  expect(mocks.listSessions).not.toHaveBeenCalled();
  expect(mocks.listSubscriptions).not.toHaveBeenCalled();
  expect(mocks.createCustomer).not.toHaveBeenCalled();
  expect(mocks.createPrice).not.toHaveBeenCalled();
  expect(mocks.createSession).not.toHaveBeenCalled();
  expect(mocks.expireSession).not.toHaveBeenCalled();
});
