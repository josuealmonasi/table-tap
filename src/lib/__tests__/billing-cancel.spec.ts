import { beforeEach, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";

vi.mock("@/lib/subscription-price", () => ({ subscriptionPlan: async () => "casa" }));
const update = vi.fn();
const retrieve = vi.fn();
const patches: Record<string, unknown>[] = [];
const rpc = vi.fn();
const periodEnd = Math.floor(Date.now() / 1000) + 86400;
vi.mock("@/lib/api-guard", () => ({ actingOwner: async () => ({ restaurantId: "r1" }) }));
vi.mock("@/lib/api-error", () => ({ apiError: async (error: string, status: number) => NextResponse.json({ error }, { status }) }));
vi.mock("@/lib/stripe", () => ({ stripe: { subscriptions: {
  update: (...a: unknown[]) => update(...a), retrieve: (...a: unknown[]) => retrieve(...a),
}, invoices: { list: async () => ({ data: [{
  status: "paid", customer: "cus_r1", lines: { data: [{
    amount: 149900, currency: "mxn", period: { start: periodEnd - 30 * 86400, end: periodEnd },
    parent: { subscription_item_details: { subscription_item: "si_1", proration: false } },
    pricing: { price_details: { price: "price_casa" } },
  }] },
}] }) } } }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({
  rpc: (...a: unknown[]) => rpc(...a),
  from: () => {
    const q = {
      select: () => q, eq: () => q,
      single: async () => ({ data: { stripe_subscription_id: "sub_1" }, error: null }),
      maybeSingle: async () => ({ data: {
        stripe_subscription_id: "sub_1", stripe_customer_id: "cus_r1", subscription_sync_revision: 0,
      }, error: null }),
      update: (patch: Record<string, unknown>) => { patches.push(patch); return q; },
      then: (resolve: (v: unknown) => unknown) => Promise.resolve({ data: [{ id: "r1" }], error: null }).then(resolve),
    }; return q;
  },
}) }));
const { POST } = await import("@/app/api/billing/cancel/route");
const run = () => POST(new Request("https://tabletap.test/api/billing/cancel", {
  method: "POST", body: JSON.stringify({ resume: false }),
}));
beforeEach(() => {
  vi.resetAllMocks(); patches.length = 0;
  rpc.mockResolvedValue({ data: true, error: null });
  const sub = { id: "sub_1", status: "active", customer: "cus_r1", metadata: { restaurant_id: "r1", plan: "casa" },
    items: { data: [{ id: "si_1", current_period_end: periodEnd,
      price: { id: "price_casa", currency: "mxn", unit_amount: 149900 } }] } };
  update.mockResolvedValue({ ...sub, cancel_at_period_end: true });
  // A portal resume overtook the cancellation response.
  retrieve.mockResolvedValue({ ...sub, cancel_at_period_end: false });
});
it("does not overwrite a newer portal resume with an older cancellation response", async () => {
  expect((await run()).status).toBe(200);
  expect(patches).toHaveLength(1);
  expect(patches[0]).toMatchObject({ plan_ends_at: null, subscribed_price: 1499, subscription_sync_revision: 1 });
});
