import { beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { POST } from "../route";

const mocks = vi.hoisted(() => {
  const db = { from: vi.fn(), rpc: vi.fn() };
  return {
    actingOwner: vi.fn(), createAdminClient: vi.fn(() => db), db,
    select: vi.fn(), eq: vi.fn(), single: vi.fn(), update: vi.fn(),
    createSession: vi.fn(),
  };
});

vi.mock("@/lib/api-guard", () => ({ actingOwner: mocks.actingOwner }));
vi.mock("@/lib/api-error", () => ({
  apiError: async (error: string, status: number) => Response.json({ error }, { status }),
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: mocks.createAdminClient }));
vi.mock("@/lib/stripe", () => ({ stripe: { billingPortal: { sessions: { create: mocks.createSession } } } }));

const origin = "https://tabletap.test";
const portalUrl = "https://billing.stripe.test/portal";
const owner = { restaurantId: "r1", email: "owner@example.com" };
const post = () => POST(new NextRequest(
  `${origin}/api/billing/portal?customer=cus_query&restaurantId=r2`,
  {
    method: "POST",
    body: JSON.stringify({ customer: "cus_body", stripe_customer_id: "cus_body", restaurantId: "r2" }),
  },
));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.actingOwner.mockResolvedValue(owner);
  mocks.db.from.mockReturnValue({ select: mocks.select, update: mocks.update });
  mocks.select.mockReturnValue({ eq: mocks.eq });
  mocks.eq.mockReturnValue({ single: mocks.single });
  mocks.single.mockResolvedValue({ data: { stripe_customer_id: "cus_owner" }, error: null });
  mocks.createSession.mockResolvedValue({ url: portalUrl });
});

it("opens the portal for the customer stored on the guard's restaurant", async () => {
  const res = await post();

  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ url: portalUrl });
  expect(mocks.db.from).toHaveBeenCalledExactlyOnceWith("restaurants");
  expect(mocks.select).toHaveBeenCalledExactlyOnceWith("stripe_customer_id");
  expect(mocks.eq).toHaveBeenCalledExactlyOnceWith("id", owner.restaurantId);
  expect(mocks.createSession).toHaveBeenCalledExactlyOnceWith({
    customer: "cus_owner", return_url: `${origin}/billing/return`,
  });
});

it("refuses an owner whose restaurant has no stored customer", async () => {
  mocks.single.mockResolvedValue({ data: { stripe_customer_id: null }, error: null });

  const res = await post();

  expect(res.status).toBe(400);
  expect(await res.json()).toEqual({ error: "apiErr.noBilling" });
  expect(mocks.eq).toHaveBeenCalledExactlyOnceWith("id", owner.restaurantId);
  expect(mocks.update).not.toHaveBeenCalled();
  expect(mocks.db.rpc).not.toHaveBeenCalled();
  expect(mocks.createSession).not.toHaveBeenCalled();
});

it("refuses a non-owner before accessing the restaurant or Stripe", async () => {
  mocks.actingOwner.mockResolvedValue(null);

  const res = await post();

  expect(res.status).toBe(403);
  expect(await res.json()).toEqual({ error: "apiErr.forbidden" });
  expect(mocks.createAdminClient).not.toHaveBeenCalled();
  expect(mocks.createSession).not.toHaveBeenCalled();
});
