import { beforeEach, describe, expect, it, vi } from "vitest";
import type Stripe from "stripe";

vi.mock("@/lib/subscription-price", () => ({ subscriptionPlan: async () => "casa" }));
const retrieve = vi.fn();
const invoices = vi.fn();
const invoiceRead = vi.fn();
const end = 1800000000;
const paidInvoice = (through = end) => ({ status: "paid", customer: customerId, lines: { data: [{
  amount: 149900, currency: "mxn", period: { start: through - 30 * 86400, end: through },
  parent: { subscription_item_details: { subscription_item: "si_1", proration: false } },
  pricing: { price_details: { price: "price_casa" } },
}] } });
const rpc = vi.fn();
const reads: unknown[] = [];
const writes: unknown[] = [];
const patches: Record<string, unknown>[] = [];
const filters: unknown[][] = [];
const customerId = "cus_r1";
vi.mock("@/lib/stripe", () => ({ stripe: { invoices: { list: invoices, retrieve: (...args: unknown[]) => invoiceRead(...args) }, subscriptions: { retrieve: (...args: unknown[]) => retrieve(...args) } } }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({
  rpc: (...args: unknown[]) => rpc(...args),
  from: () => {
    let writing = false;
    const q = {
      select: () => q,
      eq: (...args: unknown[]) => { if (writing) filters.push(args); return q; },
      update: (patch: Record<string, unknown>) => { writing = true; patches.push(patch); return q; },
      maybeSingle: async () => reads.shift(),
      then: (resolve: (value: unknown) => unknown) => Promise.resolve(writing ? writes.shift() : reads.shift()).then(resolve),
    };
    return q;
  },
}) }));
const { applySubscription } = await import("@/lib/subscription-sync");
const sub = (id = "sub_new", created = 200, status = "active") => ({
  id, created, status, customer: customerId, metadata: { restaurant_id: "r1", plan: "casa" },
  items: { data: [{ id: "si_1", price: { id: "price_casa", unit_amount: 149900, currency: "mxn" }, current_period_end: end }] },
}) as unknown as Stripe.Subscription;
const current = (id: string | null = "sub_new", revision = 0) => ({
  data: { plan: "casa", plan_status: "active", stripe_subscription_id: id, stripe_customer_id: customerId, subscription_sync_revision: revision }, error: null,
});
const down = { data: null, error: { message: "database unavailable" } };

beforeEach(() => {
  vi.resetAllMocks();
  reads.length = writes.length = patches.length = filters.length = 0;
  rpc.mockResolvedValue({ data: 1, error: null });
  retrieve.mockResolvedValue(sub());
  invoices.mockResolvedValue({ data: [paidInvoice()] });
  vi.spyOn(Date, "now").mockReturnValue((end - 10 * 86400) * 1000);
  writes.push({ data: [{ id: "r1" }], error: null });
});

describe("subscription synchronization", () => {
  it("throws a failed write so the webhook is retried", async () => {
    reads.push(current()); writes[0] = down;
    await expect(applySubscription(sub())).rejects.toThrow("Subscription update failed");
  });
  it("throws a failed read without updating the plan", async () => {
    reads.push(down);
    await expect(applySubscription(sub())).rejects.toThrow("Subscription lookup failed");
    expect(patches).toEqual([]);
  });
  it("uses Stripe's current state instead of the event's older snapshot", async () => {
    reads.push(current());
    await applySubscription(sub("sub_new", 200, "past_due"));
    expect(patches[0]).toMatchObject({ plan: "casa", plan_status: "active", subscription_sync_revision: 1 });
  });
  it("ignores a late cancellation from an older subscription", async () => {
    reads.push(current());
    retrieve.mockResolvedValueOnce(sub("sub_old", 100, "canceled")).mockResolvedValueOnce(sub());
    await applySubscription(sub("sub_old", 100, "canceled"));
    expect(patches).toEqual([]);
    expect(rpc).not.toHaveBeenCalled();
  });
  it("re-reads Stripe after another worker changed the revision", async () => {
    reads.push(current(), current("sub_new", 1));
    writes[0] = { data: [], error: null };
    writes.push({ data: [{ id: "r1" }], error: null });
    retrieve.mockResolvedValueOnce(sub()).mockResolvedValueOnce(sub("sub_new", 200, "canceled"));
    await applySubscription(sub());
    expect(retrieve).toHaveBeenCalledTimes(2);
    expect(patches[1]).toMatchObject({ plan: "carta", subscription_sync_revision: 2 });
  });
  it("asks Stripe to retry when the founder claim fails", async () => {
    reads.push(current()); rpc.mockResolvedValue(down);
    await expect(applySubscription(sub())).rejects.toThrow("Founding claim failed");
    expect(patches).toEqual([]);
  });
});

it.each(["canceled", "incomplete_expired"])("only advances the revision for an unlinked %s subscription", async status => {
  // The admin moved the restaurant, which unlinks its cancelled subscription;
  // Stripe then re-delivers that subscription's cancellation.
  reads.push(current(null, 3));
  const finished = sub("sub_old", 100, status);
  retrieve.mockResolvedValue(finished);
  await applySubscription(finished);
  expect(patches).toEqual([{ subscription_sync_revision: 4 }]);
  expect(rpc).not.toHaveBeenCalled();
});

it("still records a brand-new subscription when none is linked yet", async () => {
  reads.push(current(null));
  await applySubscription(sub());
  expect(patches).toHaveLength(1);
  expect(patches[0]).toMatchObject({ stripe_subscription_id: "sub_new", subscription_sync_revision: 1 });
  expect(filters).toContainEqual(["stripe_customer_id", customerId]);
});

it("rereads Stripe when cancellation overtakes a first activation", async () => {
  const canceled = sub("sub_new", 200, "canceled");
  reads.push(current(null, 12), current(null, 12), current(null, 13));
  writes.push({ data: [], error: null }, { data: [{ id: "r1" }], error: null });
  retrieve.mockImplementationOnce(async () => {
    await applySubscription(canceled);
    return sub();
  }).mockResolvedValue(canceled);
  await applySubscription(sub());
  expect(retrieve).toHaveBeenCalledTimes(3);
  expect(patches).toEqual([
    { subscription_sync_revision: 13 },
    expect.objectContaining({ stripe_subscription_id: "sub_new", plan: "casa", subscription_sync_revision: 13 }),
    { subscription_sync_revision: 14 },
  ]);
  expect(filters.filter(([column]) => column === "subscription_sync_revision")).toEqual([
    ["subscription_sync_revision", 12], ["subscription_sync_revision", 12], ["subscription_sync_revision", 13],
  ]);
});

it("a scheduled snapshot cannot relink a subscription after an admin move", async () => {
  reads.push(current(null, 3));
  await applySubscription(sub(), undefined, undefined, "sub_new");
  expect(patches).toEqual([]);
  expect(retrieve).not.toHaveBeenCalled();
});

it("propagates a Stripe read failure so it can be retried", async () => {
  reads.push(current()); retrieve.mockRejectedValue(new Error("Stripe unavailable"));
  await expect(applySubscription(sub())).rejects.toThrow("Stripe unavailable");
  expect(patches).toEqual([]);
});

it("accepts a newer replacement subscription", async () => {
  reads.push(current("sub_old"));
  retrieve.mockResolvedValueOnce(sub()).mockResolvedValueOnce(sub("sub_old", 100, "canceled"));
  await applySubscription(sub());
  expect(patches[0]).toMatchObject({ stripe_subscription_id: "sub_new", plan_status: "active" });
});

it("fails after bounded concurrent updates rather than acknowledging unfinished work", async () => {
  reads.push(current(), current("sub_new", 1), current("sub_new", 2));
  writes.splice(0, writes.length, ...Array.from({ length: 3 }, () => ({ data: [], error: null })));
  await expect(applySubscription(sub())).rejects.toThrow("retry required");
  expect(retrieve).toHaveBeenCalledTimes(3);
});

it("preserves the local trial and deadline after a failed first payment", async () => {
  reads.push(current(null));
  retrieve.mockResolvedValue(sub("sub_new", 200, "incomplete"));
  await applySubscription(sub());
  expect(patches).toEqual([{ subscription_sync_revision: 1 }]);
  expect(rpc).not.toHaveBeenCalled();
});
it("does not replace a live contract with a newer duplicate", async () => {
  reads.push(current("sub_old"));
  retrieve.mockResolvedValueOnce(sub()).mockResolvedValueOnce(sub("sub_old", 100));
  await expect(applySubscription(sub())).rejects.toThrow(/live subscription/);
  expect(patches).toEqual([]);
});
it("stores a scheduled cancellation date in the same revision as the price", async () => {
  reads.push(current());
  retrieve.mockResolvedValue({ ...sub(), cancel_at_period_end: true,
  });
  await applySubscription(sub());
  expect(patches[0]).toMatchObject({ plan_ends_at: new Date(1800000000000).toISOString(), subscribed_price: 1499, subscription_sync_revision: 1 });
});
it("stores a renewing subscription's period end, which recovery checks once it has passed", async () => {
  reads.push(current());
  await applySubscription(sub());
  expect(patches[0]).toMatchObject({ plan_ends_at: null, plan_period_ends_at: new Date(1800000000000).toISOString() });
});
it("clears a resumed cancellation date and an ended subscription price", async () => {
  reads.push(current());
  await applySubscription(sub());
  expect(patches[0]).toHaveProperty("plan_ends_at", null);
  reads.push(current("sub_new", 1)); writes.push({ data: [{ id: "r1" }], error: null });
  retrieve.mockResolvedValue(sub("sub_new", 200, "canceled"));
  await applySubscription(sub());
  expect(patches[1]).toMatchObject({ plan_ends_at: null, subscribed_price: null });
});

it("keeps renewal grace for a contract that was already activated", async () => {
  reads.push(current()); retrieve.mockResolvedValue(sub("sub_new", 200, "past_due"));
  await applySubscription(sub());
  expect(patches[0]).toMatchObject({ plan: "casa", plan_status: "past_due", subscribed_price: 1499 });
});
it("activates a new tier when Stripe grants a trial", async () => {
  reads.push(current(null));
  retrieve.mockResolvedValue(sub("sub_new", 200, "trialing"));
  await applySubscription(sub());
  expect(patches[0]).toMatchObject({ plan: "casa", plan_status: "trialing", stripe_subscription_id: "sub_new" });
  expect(rpc).not.toHaveBeenCalled();
});

describe("a Checkout opened for an admin's tier assignment (review bl26, finding 5)", () => {
  const assigned = (assignment: string) => ({
    ...sub(), metadata: { restaurant_id: "r1", plan: "casa", tier_assignment_id: assignment },
  }) as unknown as Stripe.Subscription;
  const row = (assignment: string | null) => ({
    data: { ...current(null).data, tier_assignment_id: assignment }, error: null,
  });

  it("grants no tier once that assignment was ended or replaced", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    for (const now of [null, "as_new"]) {
      patches.length = 0; reads.push(row(now)); writes.push({ data: [{ id: "r1" }], error: null });
      retrieve.mockResolvedValue(assigned("as_old"));
      await applySubscription(assigned("as_old"));
      expect(patches[0]).toEqual({ subscription_sync_revision: 1 });
    }
    expect(rpc).not.toHaveBeenCalled();
    expect(errors).toHaveBeenCalledWith(expect.stringContaining("ended tier assignment"), "sub_new", "r1");
    errors.mockRestore();
  });

  it("grants the tier for the assignment still current", async () => {
    reads.push(row("as_now")); retrieve.mockResolvedValue(assigned("as_now"));
    await applySubscription(assigned("as_now"));
    expect(patches[0]).toMatchObject({ plan: "casa", plan_status: "active", stripe_subscription_id: "sub_new" });
  });
});

it("keeps the tier locked after a voided renewal even when Stripe reports active", async () => {
  const old = end - 30 * 86400;
  reads.push({ ...current(), data: { ...current().data, plan_status: "locked" } });
  invoices.mockResolvedValue({ data: [paidInvoice(old)] });
  await applySubscription(sub());
  expect(invoices).toHaveBeenCalledWith({ subscription: "sub_new", status: "paid", limit: 12 });
  expect(patches[0]).toMatchObject({ plan_status: "locked", plan_period_ends_at: new Date(old * 1000).toISOString() });
  expect(rpc).not.toHaveBeenCalled();
});

it("does not link an active first subscription while its payment is still processing", async () => {
  reads.push(current(null));
  invoices.mockResolvedValue({ data: [] });
  await applySubscription(sub());
  expect(patches).toEqual([{ subscription_sync_revision: 1 }]);
  expect(rpc).not.toHaveBeenCalled();
});

describe("renewal boundary (#779 follow-up)", () => {
  const renewing = (invoice: Record<string, unknown>, status = "active", elapsedSeconds = 600) => {
    const through = Math.floor(Date.now() / 1000) - elapsedSeconds;
    reads.push(current());
    invoices.mockResolvedValue({ data: [paidInvoice(through)] });
    retrieve.mockResolvedValue({ ...sub("sub_new", 200, status), latest_invoice: "in_renewal" });
    invoiceRead.mockResolvedValue({ id: "in_renewal", ...invoice });
    return through;
  };

  it("stays active while the renewal invoice is still a draft", async () => {
    const through = renewing({ status: "draft", attempt_count: 0 });
    await applySubscription(sub());
    expect(invoiceRead).toHaveBeenCalledWith("in_renewal");
    expect(patches[0]).toMatchObject({ plan: "casa", plan_status: "active",
      plan_period_ends_at: new Date(through * 1000).toISOString() });
  });

  it("stays active while the renewal invoice is open and not yet charged", async () => {
    renewing({ status: "open", attempt_count: 0 });
    await applySubscription(sub());
    expect(patches[0]).toMatchObject({ plan_status: "active" });
  });

  it("keeps the previous paid period as past due once the renewal charge failed", async () => {
    const through = renewing({ status: "open", attempt_count: 1 });
    await applySubscription(sub());
    expect(patches[0]).toMatchObject({ plan: "casa", plan_status: "past_due",
      plan_period_ends_at: new Date(through * 1000).toISOString() });
  });

  it("is past due when Stripe says so, whatever the invoice", async () => {
    renewing({ status: "draft", attempt_count: 0 }, "past_due");
    await applySubscription(sub());
    expect(patches[0]).toMatchObject({ plan_status: "past_due" });
  });

  it.each([
    { days: 1, status: "past_due" },
    { days: 4, status: "locked" },
  ])("sets $status $days days after paid coverage ends when Stripe stays past_due", async ({ days, status }) => {
    const through = renewing({ status: "open", attempt_count: 1 }, "past_due", days * 86400);
    await applySubscription(sub());
    expect(patches[0]).toMatchObject({ plan: "casa", plan_status: status,
      plan_period_ends_at: new Date(through * 1000).toISOString() });
  });

  it("keeps the restaurant active when the renewal settles during the grace-cutoff sync", async () => {
    renewing(paidInvoice(), "past_due", 4 * 86400);
    await applySubscription(sub());
    expect(invoiceRead).toHaveBeenCalledWith("in_renewal");
    expect(patches).toEqual([expect.objectContaining({ plan: "casa", plan_status: "active",
      plan_period_ends_at: new Date(end * 1000).toISOString() })]);
  });

  it("logs a failed renewal re-read and locks access after the grace cutoff", async () => {
    const through = renewing({ status: "open" }, "active", 4 * 86400);
    const error = new Error("Stripe invoice lookup timed out");
    invoiceRead.mockRejectedValue(error);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await applySubscription(sub());
      expect(invoiceRead).toHaveBeenCalledWith("in_renewal");
      expect(log).toHaveBeenCalledWith("Subscription renewal recheck failed", "sub_new", "in_renewal", error);
      expect(patches).toEqual([expect.objectContaining({ plan: "casa", plan_status: "locked",
        plan_period_ends_at: new Date(through * 1000).toISOString() })]);
    } finally {
      log.mockRestore();
    }
  });

  it.each(["void", "uncollectible"])("a %s renewal grants no free access while Stripe reports active", async status => {
    renewing({ status, attempt_count: 0 });
    await applySubscription(sub());
    expect(patches[0]).toMatchObject({ plan_status: "past_due" });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("is past due when the subscription has no readable latest invoice", async () => {
    const through = Math.floor(Date.now() / 1000) - 86400;
    reads.push(current());
    invoices.mockResolvedValue({ data: [paidInvoice(through)] });
    await applySubscription(sub());
    expect(invoiceRead).not.toHaveBeenCalled();
    expect(patches[0]).toMatchObject({ plan_status: "past_due",
      plan_period_ends_at: new Date(through * 1000).toISOString() });
  });
});

it("an admin tier move with no proration keeps the paid period on the new tier", async () => {
  // The period was paid at the old price; the next invoice is the first at the new one.
  reads.push({ ...current(), data: { ...current().data, plan: "carta" } });
  retrieve.mockResolvedValue({ ...sub(), items: { data: [{ id: "si_1",
    price: { id: "price_casa_new", unit_amount: 149900, currency: "mxn" }, current_period_end: end }] } });
  const old = paidInvoice();
  old.lines.data[0].pricing.price_details.price = "price_carta";
  invoices.mockResolvedValue({ data: [old] });
  await applySubscription(sub());
  expect(patches[0]).toMatchObject({ plan: "casa", plan_status: "active",
    plan_period_ends_at: new Date(end * 1000).toISOString() });
});

it("a paid line at another price that already ended does not cover a voided renewal", async () => {
  const old = end - 30 * 86400;
  reads.push({ ...current(), data: { ...current().data, plan_status: "locked" } });
  const invoice = paidInvoice(old);
  invoice.lines.data[0].pricing.price_details.price = "price_carta";
  invoices.mockResolvedValue({ data: [invoice] });
  retrieve.mockResolvedValue({ ...sub(), latest_invoice: "in_void" });
  invoiceRead.mockResolvedValue({ id: "in_void", status: "void", attempt_count: 0 });
  await applySubscription(sub());
  expect(patches[0]).toMatchObject({ plan_status: "locked" });
  expect(rpc).not.toHaveBeenCalled();
});
