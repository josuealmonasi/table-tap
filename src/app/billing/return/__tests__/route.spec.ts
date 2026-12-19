import { NextRequest } from "next/server";
import { expect, it, vi } from "vitest";
import { GET } from "../route";

const { from, select, eq, session, subscription, sync, client, db } = vi.hoisted(() => {
  const eq = vi.fn(() => ({ maybeSingle: async () => ({
    data: { stripe_customer_id: "cus_1", stripe_subscription_id: null }, error: null,
  }) }));
  const select = vi.fn(() => ({ eq }));
  const from = vi.fn(() => ({ select }));
  const session = vi.fn();
  const subscription = vi.fn();
  return { from, select, eq, session, subscription, sync: vi.fn(), db: { from },
    client: { checkout: { sessions: { retrieve: session } }, subscriptions: { retrieve: subscription } } };
});

vi.mock("@/lib/api-guard", () => ({ actingOwner: async () => ({ restaurantId: "r1" }) }));
vi.mock("@/lib/stripe", () => ({ stripe: client }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => db }));
vi.mock("@/lib/subscription-sync", () => ({ applySubscription: sync }));

it("syncs the owner's completed Checkout before returning to the dashboard even without a linked subscription", async () => {
  const contract = { id: "sub_1", metadata: { restaurant_id: "r1" } };
  session.mockResolvedValue({ customer: "cus_1", client_reference_id: "r1", mode: "subscription",
    status: "complete", payment_status: "paid", subscription: "sub_1" });
  subscription.mockResolvedValue(contract);

  const response = await GET(new NextRequest("https://example.com/billing/return?session_id=cs_1"));

  expect(from).toHaveBeenCalledWith("restaurants");
  expect(select).toHaveBeenCalledWith("stripe_customer_id, stripe_subscription_id");
  expect(eq).toHaveBeenCalledWith("id", "r1");
  expect(session).toHaveBeenCalledWith("cs_1");
  expect(subscription).toHaveBeenCalledWith("sub_1");
  expect(sync).toHaveBeenCalledWith(contract, db, client, null);
  expect(response.status).toBe(303);
  expect(response.headers.get("location")).toBe("https://example.com/dashboard");
});
