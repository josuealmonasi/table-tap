import { beforeEach, describe, expect, it, vi } from "vitest";

// Each job's handler is fed the rows directly: what matters here is what it
// does with one notice, not the paging around it.
const state = vi.hoisted(() => ({ rows: [] as unknown[], results: [] as unknown[], updates: [] as Record<string, unknown>[] }));
const { plan, lock } = vi.hoisted(() => ({ plan: vi.fn(), lock: vi.fn() }));
vi.mock("../job", () => ({
  runBatch: async (_name: string, _ctx: unknown, _page: unknown, handle: (row: unknown) => Promise<boolean>) => {
    for (const row of state.rows) {
      try { state.results.push(await handle(row)); } catch (e) { state.results.push((e as Error).message); }
    }
    return { done: 0, pending: 0, failed: 0 };
  },
}));
vi.mock("@/lib/subscription-price", () => ({ registerSubscriptionPrice: vi.fn(async () => {}), subscriptionPlan: plan }));
vi.mock("@/lib/billing-operation", () => ({ withRestaurantBilling: lock }));
import { moveBoundary, recoverPriceMoves, recoverPriceCatalogue, NOTICE_DAYS } from "../price-moves";

const sec = (iso: string) => Math.floor(Date.parse(iso) / 1000);
const restaurant = { stripe_subscription_id: "sub_1", stripe_customer_id: "cus_1", founding_number: null as number | null };
let move: Record<string, unknown>;
const db = {
  from: (table: string) => {
    const q: Record<string, unknown> = {};
    const chain = () => q;
    Object.assign(q, { eq: chain, is: chain, select: chain,
      maybeSingle: async () => ({ data: table === "restaurants" ? restaurant : { ...move }, error: null }),
      update: (p: Record<string, unknown>) => {
        state.updates.push(p);
        if (table === "plan_price_notices") Object.assign(move, p);
        return q;
      },
      then: (resolve: (v: unknown) => void) => resolve({ error: null }) });
    return q;
  },
};
const calls: { schedule?: Record<string, unknown>; price?: Record<string, unknown> } = {};
const subscription = (over: Record<string, unknown> = {}) => ({
  id: "sub_1", status: "active", cancel_at_period_end: false, cancel_at: null, schedule: null,
  customer: "cus_1", metadata: { restaurant_id: "r1" },
  items: { data: [{ current_period_end: sec("2026-12-05T00:00:00Z"),
    price: { id: "price_old", currency: "mxn", product: "prod_casa", recurring: { interval: "month", interval_count: 1 } } }] },
  ...over,
});
let sub = subscription();
const schedule = { id: "sched_1", phases: [{ start_date: sec("2026-11-05T00:00:00Z") }] };
const client = {
  subscriptions: { retrieve: async () => sub },
  prices: { create: async (p: Record<string, unknown>) => ((calls.price = p), { id: "price_new" }) },
  subscriptionSchedules: {
    create: vi.fn(async () => schedule),
    retrieve: vi.fn(async () => schedule),
    update: vi.fn(async (_id: string, p: Record<string, unknown>) => ((calls.schedule = p), { id: "sched_1" })),
  },
};
const ctx = () => ({ db, client, deadline: Date.now() + 60_000 }) as never;
const notice = (sentAt: string, effectiveAt: string) => ({
  change_id: "c1", restaurant_id: "r1", created_at: sentAt, sent_at: sentAt,
  plan_price_changes: { plan: "casa", new_monthly_price: 2999, effective_at: effectiveAt },
  restaurants: { stripe_subscription_id: "sub_1" },
});

beforeEach(() => {
  vi.clearAllMocks();
  state.rows = []; state.results = []; state.updates = [];
  calls.schedule = undefined; calls.price = undefined; sub = subscription();
  move = { stripe_schedule_id: null, move_attempt: null, moves_at: null, move_skipped: null };
  restaurant.founding_number = null;
  plan.mockResolvedValue("casa");
  lock.mockImplementation((_db, _restaurant, action) => action({ write: async (write: () => Promise<unknown>) => await write() }));
});

describe("the renewal the new price starts at", () => {
  it("is the first period end on or after the later of the date and 30 days of notice", () => {
    expect(moveBoundary(sec("2026-12-05T00:00:00Z"), new Date("2026-12-01T00:00:00Z"), "month")).toBe(sec("2026-12-05T00:00:00Z"));
    expect(moveBoundary(sec("2026-12-05T00:00:00Z"), new Date("2027-01-20T00:00:00Z"), "month")).toBe(sec("2027-02-05T00:00:00Z"));
    expect(moveBoundary(sec("2026-12-05T00:00:00Z"), new Date("2027-01-20T00:00:00Z"), "year")).toBe(sec("2027-12-05T00:00:00Z"));
  });
});

describe("moving a notified subscriber", () => {
  it("schedules the new price from the renewal at least 30 days after the notice, with no proration", async () => {
    // Notice sent Nov 18, effective Dec 1: 30 days of notice wins → first renewal on/after Dec 18 = Jan 5.
    state.rows = [notice("2026-11-18T00:00:00Z", "2026-12-01T00:00:00Z")];
    await recoverPriceMoves(ctx());
    expect(state.results).toEqual([true]);
    expect(calls.price).toMatchObject({ currency: "mxn", unit_amount: 299900, product: "prod_casa" });
    const phases = calls.schedule!.phases as Record<string, unknown>[];
    expect(phases[0]).toMatchObject({ items: [{ price: "price_old", quantity: 1 }], end_date: sec("2027-01-05T00:00:00Z") });
    expect(phases[1]).toMatchObject({ items: [{ price: "price_new", quantity: 1 }], start_date: sec("2027-01-05T00:00:00Z"), proration_behavior: "none" });
    expect(sec("2027-01-05T00:00:00Z") * 1000 - Date.parse("2026-11-18T00:00:00Z")).toBeGreaterThanOrEqual(NOTICE_DAYS * 86_400_000);
    expect(state.updates.at(-1)).toMatchObject({ stripe_schedule_id: "sched_1", moves_at: "2027-01-05T00:00:00.000Z" });
  });

  it("skips, and records why, a subscription set to end or on an interval we do not sell", async () => {
    state.rows = [notice("2026-11-18T00:00:00Z", "2026-12-01T00:00:00Z")];
    sub = subscription({ cancel_at_period_end: true });
    await recoverPriceMoves(ctx());
    expect(state.updates.at(-1)).toEqual({ move_skipped: "cancels" });
    move.move_skipped = null;
    sub = subscription({ items: { data: [{ current_period_end: 0, price: { id: "p", currency: "mxn", product: "x", recurring: { interval: "month", interval_count: 3 } } }] } });
    await recoverPriceMoves(ctx());
    expect(state.updates.at(-1)).toEqual({ move_skipped: "not_monthly" });
    expect(calls.schedule).toBeUndefined();
  });

  it("moves a yearly subscriber to ten of the new months, at their yearly renewal", async () => {
    state.rows = [notice("2026-11-18T00:00:00Z", "2026-12-01T00:00:00Z")];
    sub = subscription({ items: { data: [{ current_period_end: sec("2027-06-05T00:00:00Z"),
      price: { id: "price_old", currency: "mxn", product: "prod_casa", recurring: { interval: "year", interval_count: 1 } } }] } });
    await recoverPriceMoves(ctx());
    expect(state.results).toEqual([true]);
    expect(calls.price).toMatchObject({ unit_amount: 2999000, recurring: { interval: "year" } });
    expect((calls.schedule!.phases as Record<string, unknown>[])[0]).toMatchObject({ end_date: sec("2027-06-05T00:00:00Z") });
  });

  it("retries an overdue subscription on a later run instead of skipping it for good", async () => {
    state.rows = [notice("2026-11-18T00:00:00Z", "2026-12-01T00:00:00Z")];
    sub = subscription({ status: "past_due" });
    await recoverPriceMoves(ctx());
    expect(state.results).toEqual(["subscription not in good standing"]);
    expect(state.updates).toEqual([]);
  });

  it("does not schedule the old tier's new price after the owner upgrades", async () => {
    const row = notice("2026-11-18T00:00:00Z", "2026-12-01T00:00:00Z");
    row.plan_price_changes.plan = "servicio";
    state.rows = [row];
    await recoverPriceMoves(ctx());
    expect(lock).toHaveBeenCalledWith(db, "r1", expect.any(Function));
    expect(move.move_skipped).toBe("tier_changed");
    expect(client.subscriptionSchedules.create).not.toHaveBeenCalled();
  });

  it("rechecks founding eligibility after a notice was queued", async () => {
    state.rows = [notice("2026-11-18T00:00:00Z", "2026-12-01T00:00:00Z")];
    restaurant.founding_number = 12;
    await recoverPriceMoves(ctx());
    expect(move.move_skipped).toBe("founder");
    expect(client.subscriptionSchedules.create).not.toHaveBeenCalled();
  });

  it("resumes phase configuration after Stripe created the schedule and the update failed", async () => {
    state.rows = [notice("2026-11-18T00:00:00Z", "2026-12-01T00:00:00Z")];
    client.subscriptionSchedules.update.mockRejectedValueOnce(new Error("interrupted"));
    await recoverPriceMoves(ctx());
    expect(state.results).toEqual(["interrupted"]);
    expect(move).toMatchObject({ stripe_schedule_id: schedule.id, moves_at: null, move_skipped: null });
    sub = subscription({ schedule: schedule.id });
    await recoverPriceMoves(ctx());
    expect(client.subscriptionSchedules.create).toHaveBeenCalledTimes(1);
    expect(client.subscriptionSchedules.retrieve).toHaveBeenCalledWith(schedule.id);
    expect(state.results).toEqual(["interrupted", true]);
    expect(move.moves_at).toBe("2027-01-05T00:00:00.000Z");
  });

  it("reuses the persisted creation key when Stripe attaches a schedule before the reply is lost", async () => {
    state.rows = [notice("2026-11-18T00:00:00Z", "2026-12-01T00:00:00Z")];
    client.subscriptionSchedules.create.mockRejectedValueOnce(new Error("lost reply"));
    await recoverPriceMoves(ctx());
    expect(move.stripe_schedule_id).toBeNull();
    expect(move.move_attempt).toMatchObject({ id: expect.any(String), subscription: "sub_1" });
    sub = subscription({ schedule: schedule.id });
    await recoverPriceMoves(ctx());
    expect(client.subscriptionSchedules.create).toHaveBeenCalledTimes(2);
    expect(client.subscriptionSchedules.create.mock.calls[1]).toEqual(client.subscriptionSchedules.create.mock.calls[0]);
    expect(move.moves_at).toBe("2027-01-05T00:00:00.000Z");
  });
});

describe("the catalogue price for new subscriptions", () => {
  it("changes once at the effective date and clears the configured Stripe Price", async () => {
    state.rows = [{ id: "c1", created_at: "2026-11-18T00:00:00Z", plan: "casa", new_monthly_price: 2999 }];
    await recoverPriceCatalogue(ctx());
    expect(state.updates[0]).toEqual({ monthly_price: 2999, list_price: 2999, stripe_price_id: null });
    expect(state.updates[1]).toMatchObject({ applied_at: expect.any(String) });
  });
});
