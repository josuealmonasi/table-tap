import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fixture, old } from "./fixtures";

const { apply } = vi.hoisted(() => ({ apply: vi.fn() }));
vi.mock("@/lib/stripe", () => ({ stripe: {} }));
vi.mock("@/lib/subscription-sync", () => ({ applySubscription: apply }));
const { recoverSubscriptions } = await import("../subscriptions");

const day = 24 * 3600 * 1000;
const ago = (days: number) => new Date(Date.now() - days * day).toISOString();
const paid = (over: Record<string, unknown> = {}) => ({ id: "r1", plan: "casa", plan_status: "active",
  stripe_subscription_id: "sub", created_at: old, plan_ends_at: null, plan_period_ends_at: null, ...over });
let f: ReturnType<typeof fixture>;
beforeEach(() => { vi.clearAllMocks(); f = fixture(); });

/** What the webhook transition would store for Stripe's answer. */
function storesStripeState() {
  apply.mockImplementation(async (sub: { status: string; current_period_end?: string }) => {
    const row = f.tables.restaurants[0];
    if (sub.status === "canceled") Object.assign(row, { plan: "carta", plan_status: "active", plan_ends_at: null, plan_period_ends_at: null });
    else if (sub.status === "unpaid") Object.assign(row, { plan_status: "locked" });
    else Object.assign(row, { plan_period_ends_at: sub.current_period_end });
  });
}

it("finding 3: a cancellation whose webhook never arrived downgrades through the webhook transition", async () => {
  f.tables.restaurants = [paid({ plan_ends_at: ago(4), plan_period_ends_at: ago(4) })];
  const sub = { id: "sub", status: "canceled", metadata: { restaurant_id: "r1" } };
  f.client.subscriptions.retrieve.mockResolvedValue(sub);
  storesStripeState();
  expect(await recoverSubscriptions(f.context)).toMatchObject({ done: 1, pending: 0, failed: 0 });
  expect(apply).toHaveBeenCalledWith(sub, f.context.db, f.context.client, "sub");
  expect(f.tables.restaurants[0]).toMatchObject({ plan: "carta" });
});

it("finding 3: an unpaid renewal past its period end locks through the existing path", async () => {
  f.tables.restaurants = [paid({ plan_period_ends_at: ago(5) })];
  f.client.subscriptions.retrieve.mockResolvedValue({ id: "sub", status: "unpaid", metadata: { restaurant_id: "r1" } });
  storesStripeState();
  expect(await recoverSubscriptions(f.context)).toMatchObject({ done: 1, failed: 0 });
  expect(f.tables.restaurants[0]).toMatchObject({ plan: "casa", plan_status: "locked" });
});

it("finding 3: a Stripe read error never downgrades and stays pending", async () => {
  f.tables.restaurants = [paid({ plan_period_ends_at: ago(5) })];
  f.client.subscriptions.retrieve.mockRejectedValue(new Error("Stripe offline"));
  expect(await recoverSubscriptions(f.context)).toMatchObject({ done: 0, pending: 1, failed: 1 });
  expect(apply).not.toHaveBeenCalled();
  expect(f.tables.restaurants[0]).toMatchObject({ plan: "casa", plan_status: "active" });
});

it("finding 3: a renewal that Stripe confirms moves the period forward and leaves the queue", async () => {
  f.tables.restaurants = [paid({ plan_period_ends_at: ago(4) })];
  f.client.subscriptions.retrieve.mockResolvedValue({ id: "sub", status: "active", metadata: { restaurant_id: "r1" },
    current_period_end: new Date(Date.now() + 26 * day).toISOString() });
  storesStripeState();
  expect(await recoverSubscriptions(f.context)).toMatchObject({ done: 1, pending: 0 });
  expect(f.tables.restaurants[0]).toMatchObject({ plan: "casa", plan_status: "active" });
});

it("finding 3: leaves restaurants inside the grace window, on the free tier or without a subscription alone", async () => {
  f.tables.restaurants = [paid({ plan_period_ends_at: ago(1) }), paid({ id: "r2", plan: "carta", plan_period_ends_at: ago(9) }),
    paid({ id: "r3", stripe_subscription_id: null, plan_period_ends_at: ago(9) }), paid({ id: "r4", plan: "carta", plan_period_ends_at: null }),
    paid({ id: "r5", stripe_subscription_id: null, plan_period_ends_at: null })];
  expect(await recoverSubscriptions(f.context)).toMatchObject({ done: 0, pending: 0, failed: 0 });
  expect(f.client.subscriptions.retrieve).not.toHaveBeenCalled();
});

it("backfill: a paid restaurant synced before the period column is read once and gets its period end", async () => {
  f.tables.restaurants = [paid({ plan_period_ends_at: null })];
  const end = new Date(Date.now() + 20 * day).toISOString();
  const sub = { id: "sub", status: "active", metadata: { restaurant_id: "r1" }, current_period_end: end };
  f.client.subscriptions.retrieve.mockResolvedValue(sub);
  storesStripeState();
  expect(await recoverSubscriptions(f.context)).toMatchObject({ done: 1, pending: 0, failed: 0 });
  expect(apply).toHaveBeenCalledWith(sub, f.context.db, f.context.client, "sub");
  expect(f.tables.restaurants[0]).toMatchObject({ plan: "casa", plan_status: "active", plan_period_ends_at: end });
  // Stored: the next run leaves it alone.
  vi.clearAllMocks();
  expect(await recoverSubscriptions(f.context)).toMatchObject({ done: 0, pending: 0 });
  expect(f.client.subscriptions.retrieve).not.toHaveBeenCalled();
});

it("backfill: a Stripe read error stores nothing and downgrades nothing", async () => {
  f.tables.restaurants = [paid({ plan_period_ends_at: null })];
  f.client.subscriptions.retrieve.mockRejectedValue(new Error("Stripe offline"));
  expect(await recoverSubscriptions(f.context)).toMatchObject({ done: 0, pending: 1, failed: 1 });
  expect(apply).not.toHaveBeenCalled();
  expect(f.tables.restaurants[0]).toMatchObject({ plan: "casa", plan_status: "active", plan_period_ends_at: null });
});

it("backfill: reads at most one page per run", async () => {
  const { BATCH_SIZE } = await import("../job");
  f.tables.restaurants = Array.from({ length: BATCH_SIZE + 5 }, (_, i) => paid({ id: `r${i}`, plan_period_ends_at: null }));
  f.client.subscriptions.retrieve.mockImplementation(async (id: string) => ({ id, status: "active", metadata: { restaurant_id: "nobody" } }));
  await recoverSubscriptions(f.context);
  expect(f.client.subscriptions.retrieve.mock.calls.length).toBeLessThanOrEqual(BATCH_SIZE);
});

const completedCheckout = {
  mode: "subscription", status: "complete", client_reference_id: "r1",
  customer: "cus_1", subscription: "sub_first", payment_status: "paid",
};

it("discovers a paid first subscription from Checkout when no webhook linked it", async () => {
  const row = paid({ plan: "carta", stripe_subscription_id: null, stripe_customer_id: "cus_1" });
  f.tables.restaurants = [row];
  const sub = { id: "sub_first", customer: "cus_1", status: "active", metadata: { restaurant_id: "r1" } };
  f.client.checkout.sessions.list.mockResolvedValue({ data: [completedCheckout] });
  f.client.subscriptions.retrieve.mockResolvedValue(sub);
  apply.mockImplementationOnce(async () => { row.stripe_subscription_id = sub.id; });
  expect(await recoverSubscriptions(f.context)).toMatchObject({ done: 1, pending: 0, failed: 0 });
  expect(f.client.checkout.sessions.list).toHaveBeenCalledExactlyOnceWith({ customer: "cus_1", status: "complete", limit: 25 });
  expect(apply).toHaveBeenCalledExactlyOnceWith(sub, f.context.db, f.context.client, null);
});

it("discards first checkouts that are unpaid, belong to another restaurant, or were assigned an obsolete tier", async () => {
  f.tables.restaurants = [paid({ plan: "carta", stripe_subscription_id: null, stripe_customer_id: "cus_1", tier_assignment_id: "new" })];
  f.client.checkout.sessions.list.mockResolvedValue({ data: [
    { ...completedCheckout, subscription: "unpaid", payment_status: "unpaid" },
    { ...completedCheckout, subscription: "foreign", client_reference_id: "r2" },
    completedCheckout,
  ] });
  f.client.subscriptions.retrieve.mockResolvedValue({
    id: "sub_first", customer: "cus_1", status: "active", metadata: { restaurant_id: "r1", tier_assignment_id: "old" },
  });
  expect(await recoverSubscriptions(f.context)).toMatchObject({ done: 0, failed: 0 });
  expect(f.client.subscriptions.retrieve).toHaveBeenCalledExactlyOnceWith("sub_first");
  expect(apply).not.toHaveBeenCalled();
});

afterEach(() => vi.useRealTimers());
it("N8: reserves time for cancellation and backfill despite sustained unpaid reads", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  for (let run = 0; run < 2; run++) {
    f = fixture();
    f.tables.restaurants = [
      ...Array.from({ length: 8 }, (_, n) => paid({ id: `unpaid${n}`, stripe_subscription_id: `sub${n}`, plan_status: "locked" })),
      paid({ id: "expired", stripe_subscription_id: "expired", plan_period_ends_at: ago(4) }),
      paid({ id: "backfill", stripe_subscription_id: "backfill" }),
    ];
    f.client.subscriptions.retrieve.mockImplementation(async (id: string) => {
      vi.advanceTimersByTime(1500);
      return { id, metadata: { restaurant_id: id === "expired" || id === "backfill" ? id : `unpaid${id.slice(3)}` } };
    });
    await recoverSubscriptions(f.context);
    expect(f.client.subscriptions.retrieve.mock.calls.map(([id]) => id)).toContain("expired");
    expect(f.client.subscriptions.retrieve.mock.calls.map(([id]) => id)).toContain("backfill");
  }
});
