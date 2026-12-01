import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The one order guard (order-guard.ts): every refusal each channel gives, in
 * the order it gives them, and every exemption ORDER_CHANNELS grants.
 */
const m = vi.hoisted(() => ({
  frozen: null as string | null,
  blocked: new Set<string>(),
  plan: { limits: { features: ["onlineOrdering", "dineIn", "deferredPayment"] } } as { limits: { features: string[] } } | null,
  closedNow: false,
  verified: { ok: true, lines: [{ itemId: "i1", price: 100, qty: 1 }] } as Record<string, unknown>,
  stock: { ok: true, low: [], short: [], reservationId: "r1" } as Record<string, unknown>,
  revision: "rev" as string | null,
  current: { lines: [], price: { total: 100 } } as unknown,
  same: true,
  suspendedRow: { suspended_at: null } as { suspended_at: string | null } | null,
  calls: [] as string[],
}));

const answer = (error: string, status: number, extra?: Record<string, unknown>) => NextResponse.json({ error, ...extra }, { status });
vi.mock("@/lib/api-error", () => ({
  apiError: async (error: string, status: number, vars?: unknown, extra?: Record<string, unknown>) => answer(error, status, { vars, ...extra }),
}));
vi.mock("@/lib/plan", () => ({ can: (limits: { features: string[] } | undefined, f: string) => Boolean(limits?.features?.includes(f)) }));
vi.mock("@/lib/plan-server", () => ({ getPlan: async () => { m.calls.push("getPlan"); return m.plan; } }));
vi.mock("@/lib/plan-guard", () => ({
  frozenBlocks: async () => { m.calls.push("frozen"); return m.frozen ? answer(m.frozen, 402) : null; },
  planBlocks: async (_: string, f: string) => { m.calls.push(`plan:${f}`); return m.blocked.has(f) ? answer(`plan.needs.${f}`, 403) : null; },
}));
vi.mock("@/lib/checkout/orderable-now", () => ({
  orderableNow: async () => { m.calls.push("menus"); return { closedNow: m.closedNow, onOpenMenu: () => true }; },
}));
vi.mock("@/lib/promotions-on-sale", () => ({
  promotionsOnSale: async (_db: unknown, _id: string, opts?: unknown) => { m.calls.push(`promotions:${JSON.stringify(opts ?? null)}`); return []; },
}));
vi.mock("@/lib/checkout/verified-lines", () => ({
  verifiedLines: async (_db: unknown, _id: string, input: { maxLines?: number }) => { m.calls.push(`lines:${input.maxLines ?? "-"}`); return m.verified; },
}));
vi.mock("@/lib/checkout/cart-error", () => ({
  refuseCart: async (r: { kind: string }) => answer(`cart:${r.kind}`, 400),
  refuseShortStock: async () => answer("apiErr.onlyLeft", 409),
}));
vi.mock("@/lib/cart-rejection", () => ({ rejectionMessage: (r: { kind: string }) => ({ key: `msg:${r.kind}`, vars: {} }) }));
vi.mock("@/lib/stock-service", () => ({ reserveStock: async () => { m.calls.push("reserve"); return m.stock; } }));
vi.mock("@/lib/offline-pricing", () => ({
  currentOfflinePrice: async () => { m.calls.push("reprice"); if (m.current === undefined) throw new Error("unreadable"); return m.current; },
  sameOfflinePrice: () => m.same,
}));

const { guardOrder } = await import("@/lib/order-guard");
const { ORDER_CHANNELS } = await import("@/lib/order-channels");

const db = {
  rpc: async () => ({ data: m.revision, error: m.revision === null ? { message: "x" } : null }),
  from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: m.suspendedRow, error: null }) }) }) }),
} as never;
const open = { closing_at: null, suspended_at: null, accepting_orders: true, allow_pay_later: true, stripe_account_id: "acct", stripe_charges_enabled: true };
const error = async (r: NextResponse | null | undefined) => r ? { status: r.status, ...(await r.json()) } : null;

beforeEach(() => {
  Object.assign(m, {
    frozen: null, blocked: new Set(), closedNow: false, revision: "rev", same: true, calls: [],
    plan: { limits: { features: ["onlineOrdering", "dineIn", "deferredPayment"] } },
    verified: { ok: true, lines: [{ itemId: "i1", price: 100, qty: 1 }] },
    stock: { ok: true, low: [], short: [], reservationId: "r1" },
    current: { lines: [], price: { total: 100 } }, suspendedRow: { suspended_at: null },
  });
});

describe("the step order each channel walks", () => {
  it("throws when a step runs before the ones its channel lists ahead of it", async () => {
    await expect(guardOrder({ channel: "waiter", restaurantId: "r" }).state(db, open)).rejects.toThrow(/ran state before access/);
    await expect(guardOrder({ channel: "diner", restaurantId: "r" }).lines([])).rejects.toThrow(/ran lines before state, method/);
    await expect(guardOrder({ channel: "till", restaurantId: "r" }).method({ pay: "cash" })).rejects.toThrow(/ran method before access/);
    await expect(guardOrder({ channel: "recover", restaurantId: "r" }).prices(db, {} as never)).rejects.toThrow(/before access/);
    await expect(guardOrder({ channel: "diner", restaurantId: "r" }).reserveStock(0)).rejects.toThrow(/before lines/);
  });

  it("throws on a step its channel does not have", async () => {
    await expect(guardOrder({ channel: "diner", restaurantId: "r" }).access()).rejects.toThrow(/diner has no access step/);
    await expect(guardOrder({ channel: "till", restaurantId: "r" }).intake(db)).rejects.toThrow(/till has no intake step/);
    await expect(guardOrder({ channel: "upload", restaurantId: "r" }).prices(db, {} as never)).rejects.toThrow(/upload has no prices step/);
  });

  it("decides every precondition for every channel", () => {
    for (const policy of Object.values(ORDER_CHANNELS)) expect(Object.keys(policy.rules)).toHaveLength(9);
    expect(ORDER_CHANNELS.offline.rules.menuOpen).toHaveProperty("exempt");
    expect(ORDER_CHANNELS.offline.rules.itemAvailable).toHaveProperty("exempt");
    expect(ORDER_CHANNELS.recover.rules.pricesVerified).toHaveProperty("exempt");
    expect(ORDER_CHANNELS.recover.rules.planAllows).toHaveProperty("exempt");
    expect(ORDER_CHANNELS.recover.rules.notSuspended).toHaveProperty("exempt");
    expect(ORDER_CHANNELS.upload.rings).toBe(false);
  });
});

describe("access", () => {
  it("waiter: frozen, then the dine-in tier, then the waiter tier", async () => {
    const g = () => guardOrder({ channel: "waiter", restaurantId: "r" });
    m.frozen = "plan.frozen";
    expect(await error(await g().access())).toMatchObject({ error: "plan.frozen", status: 402 });
    m.frozen = null; m.blocked = new Set(["dineIn", "waiterService"]);
    expect(await error(await g().access())).toMatchObject({ error: "plan.needs.dineIn", status: 403 });
    m.blocked = new Set(["waiterService"]); m.calls = [];
    expect(await error(await g().access())).toMatchObject({ error: "plan.needs.waiterService" });
    expect(m.calls).toEqual(["frozen", "plan:dineIn", "plan:waiterService"]);
  });

  it("till: frozen, then the till tier; an open account needs its own tier, cash and card do not", async () => {
    m.blocked = new Set(["pos"]);
    expect(await error(await guardOrder({ channel: "till", restaurantId: "r" }).access())).toMatchObject({ error: "plan.needs.pos" });
    m.blocked = new Set(["openAccounts"]);
    const g = guardOrder({ channel: "till", restaurantId: "r" });
    expect(await g.access()).toBeNull();
    expect((await g.method({ pay: "cash" })).refused).toBeUndefined();
    expect(await error((await g.method({ pay: "account" })).refused)).toMatchObject({ error: "plan.needs.openAccounts", status: 403 });
  });

  it("recover: a manager only, and no plan is asked", async () => {
    expect(await error(await guardOrder({ channel: "recover", restaurantId: "r" }).access("cashier"))).toMatchObject({ error: "apiErr.forbidden", status: 403 });
    expect(await guardOrder({ channel: "recover", restaurantId: "r" }).access("manager")).toBeNull();
    expect(m.calls).toEqual([]);
  });
});

describe("state", () => {
  const walk = async (channel: "diner" | "waiter" | "till", restaurant: object, input = {}) => {
    const g = guardOrder({ channel, restaurantId: "r" });
    if (channel !== "diner") await g.access();
    if (channel === "till") await g.method({ pay: "cash" });
    return await error(await g.state(db, { ...open, ...restaurant }, input));
  };

  it("refuses a closing restaurant before anything else, on every online channel", async () => {
    for (const c of ["diner", "waiter"] as const) {
      expect(await walk(c, { closing_at: "now", suspended_at: "now" })).toMatchObject({ error: "apiErr.restaurantClosing", status: 409 });
    }
    expect(await walk("till", { closing_at: "now" }, { held: true })).toMatchObject({ error: "apiErr.restaurantClosing", held: true });
    expect(await walk("till", { closing_at: "now" })).toMatchObject({ held: false });
  });

  it("refuses a suspended restaurant; the till keeps money collected before it", async () => {
    expect(await walk("diner", { suspended_at: "2026-01-02" })).toMatchObject({ error: "apiErr.restaurantSuspended", status: 409 });
    expect(await walk("waiter", { suspended_at: "2026-01-02" })).toMatchObject({ error: "apiErr.restaurantSuspended" });
    expect(await walk("till", { suspended_at: "2026-01-02" })).toMatchObject({ error: "apiErr.restaurantSuspended" });
    expect(await walk("till", { suspended_at: "2026-01-02" }, { collectedAt: "2026-01-03" })).toMatchObject({ held: true });
    const queued = { collectedAt: "2026-01-01", queuedBefore: async () => true };
    expect(await walk("till", { suspended_at: "2026-01-02" }, queued)).toBeNull();
  });

  it("diner: paused, Caja, then a table without the dine-in tier", async () => {
    expect(await walk("diner", { accepting_orders: false })).toMatchObject({ error: "apiErr.notAccepting", status: 409 });
    m.plan = { limits: { features: ["dineIn"] } };
    expect(await walk("diner", {})).toMatchObject({ error: "apiErr.orderAtRegister", status: 409 });
    m.plan = { limits: { features: ["onlineOrdering"] } };
    expect(await walk("diner", {})).toBeNull();
    expect(await walk("diner", {}, { tableId: "t" })).toMatchObject({ error: "plan.needs.dineIn", status: 403, vars: { plan: "Servicio" } });
    m.plan = null;
    expect(await walk("diner", {})).toBeNull();
    expect(await walk("diner", {}, { tableId: "t" })).toMatchObject({ error: "plan.needs.dineIn" });
  });

  it("refuses when no menu is serving, on every online channel", async () => {
    m.closedNow = true;
    for (const c of ["diner", "waiter", "till"] as const) expect(await walk(c, {})).toMatchObject({ error: "apiErr.closedNow", status: 409 });
  });

  it("asks the staff channels' plan once, before the body, and not again with the row", async () => {
    m.calls = [];
    await walk("waiter", {});
    expect(m.calls).toEqual(["frozen", "plan:dineIn", "plan:waiterService", "menus"]);
  });
});

describe("method (diner)", () => {
  const method = async (payLater: unknown, restaurant: object = {}) => {
    const g = guardOrder({ channel: "diner", restaurantId: "r" });
    await g.state(db, open);
    return await g.method({ payLater, restaurant: { ...open, ...restaurant } });
  };

  it("refuses pay-later the switch or the plan does not allow", async () => {
    expect(await error((await method(true, { allow_pay_later: false })).refused)).toMatchObject({ error: "apiErr.payLaterNotAllowed", status: 403 });
    m.plan = { limits: { features: ["onlineOrdering"] } };
    expect(await error((await method(true)).refused)).toMatchObject({ error: "apiErr.payLaterNotAllowed" });
  });

  it("refuses a card without a connected account, and lets pay-later through without one", async () => {
    expect(await error((await method(false, { stripe_charges_enabled: false })).refused)).toMatchObject({ error: "apiErr.noCardPayments", status: 409 });
    expect(await method(true, { stripe_account_id: null })).toEqual({ deferred: true });
    expect(await method(undefined)).toEqual({ deferred: false });
  });
});

describe("lines, prices and stock", () => {
  const ready = async (channel: "diner" | "waiter" | "till") => {
    const g = guardOrder({ channel, restaurantId: "r" });
    if (channel !== "diner") await g.access();
    if (channel === "till") await g.method({ pay: "cash" });
    await g.state(db, open);
    if (channel === "diner") await g.method({ payLater: false, restaurant: open });
    return g;
  };

  it("caps only the card path at Stripe's ceiling, and reads only live promotions there", async () => {
    m.calls = [];
    await (await ready("diner")).lines([]);
    expect(m.calls.slice(-2)).toEqual(['promotions:{"activeOnly":true}', "lines:98"]);
    m.calls = [];
    await (await ready("waiter")).lines([]);
    expect(m.calls.slice(-2)).toEqual(["promotions:null", "lines:-"]);
  });

  it("answers a refused cart in the diner's shape, and in the staff screens' shape", async () => {
    m.verified = { ok: false, rejection: { kind: "unavailable" } };
    expect(await error((await (await ready("diner")).lines([])).refused)).toMatchObject({ error: "cart:unavailable", status: 400 });
    expect(await error((await (await ready("till")).lines([])).refused)).toMatchObject({ error: "msg:unavailable", status: 400 });
    m.verified = { ok: false, rejection: null };
    for (const c of ["diner", "waiter"] as const) {
      expect(await error((await (await ready(c)).lines([])).refused)).toMatchObject({ error: "apiErr.verifyItems", status: 400 });
    }
  });

  it("refuses a total above what the diner reviewed, after giving back what was claimed", async () => {
    const g = await ready("diner");
    await g.lines([]);
    const giveBack = vi.fn(async () => {});
    expect(await g.reviewedTotal(100, 100.004, giveBack)).toBeNull();
    expect(await g.reviewedTotal(100, undefined, giveBack)).toBeNull();
    expect(giveBack).not.toHaveBeenCalled();
    expect(await error(await g.reviewedTotal(100, 80, giveBack))).toMatchObject({ error: "apiErr.pricesChanged", status: 409, prices: { i1: 100 } });
    expect(giveBack).toHaveBeenCalledOnce();
  });

  it("reserves the verified lines' stock, and answers a shortfall in each channel's shape", async () => {
    const g = await ready("waiter");
    await g.lines([]);
    expect(await g.reserveStock(3)).toMatchObject({ ok: true, reservationId: "r1" });
    expect(await error(await g.refuseShortStock([]))).toMatchObject({ code: "outOfStock", status: 409 });
    expect(await error(await guardOrder({ channel: "diner", restaurantId: "r" }).refuseShortStock([]))).toMatchObject({ error: "apiErr.onlyLeft" });
  });

  it("answers the closing trigger as each channel always has", async () => {
    expect(await error(await guardOrder({ channel: "offline", restaurantId: "r" }).refuseClosing()))
      .toMatchObject({ error: "apiErr.restaurantClosing", held: true, reviewReason: "apiErr.restaurantClosing" });
    expect(await error(await guardOrder({ channel: "recover", restaurantId: "r" }).refuseClosing())).toMatchObject({ held: true });
    expect(await error(await guardOrder({ channel: "waiter", restaurantId: "r" }).refuseClosing())).not.toHaveProperty("held");
  });
});

describe("offline receipts", () => {
  const input = { body: {}, restaurant: { service_pct: 0, service_enabled: false }, charge: { total: 100 }, savedLines: [] } as never;

  it("intake: a frozen or downgraded plan blocks, an unreadable or suspended restaurant counts as suspended", async () => {
    m.blocked = new Set(["pos"]);
    m.suspendedRow = null;
    const intake = await guardOrder({ channel: "upload", restaurantId: "r" }).intake(db);
    expect(await error(intake.blocked)).toMatchObject({ error: "plan.needs.pos" });
    expect(intake.suspended).toBe(true);
    m.blocked = new Set(); m.suspendedRow = { suspended_at: null };
    expect(await guardOrder({ channel: "offline", restaurantId: "r" }).intake(db)).toEqual({ blocked: null, suspended: false });
  });

  it("prices: a changed price or an unreadable menu sends the receipt to a manager", async () => {
    const g = () => guardOrder({ channel: "offline", restaurantId: "r" });
    m.same = false;
    expect(await error((await g().prices(db, input)).refused)).toMatchObject({ error: "apiErr.offlineApproval", status: 409, held: true });
    m.same = true; m.current = undefined;
    expect(await error((await g().prices(db, input)).refused)).toMatchObject({ error: "apiErr.verifyOrders", status: 503, held: true });
    m.revision = null;
    expect(await error((await g().prices(db, input)).refused)).toMatchObject({ error: "apiErr.verifyOrders" });
    m.revision = "rev"; m.current = { lines: [], price: { total: 100 } };
    expect(await g().prices(db, input)).toMatchObject({ revision: "rev" });
  });

  it("recover is exempt from the reprice: the manager accepts the collected price, and drift is still measured", async () => {
    m.same = false; m.revision = null; m.calls = [];
    const g = guardOrder({ channel: "recover", restaurantId: "r" });
    await g.access("owner");
    expect(await g.prices(db, input)).toMatchObject({ revision: null, current: { price: { total: 100 } } });
    expect(m.calls).toEqual(["reprice"]);
    m.current = undefined;
    const h = guardOrder({ channel: "recover", restaurantId: "r" });
    await h.access("owner");
    expect(await h.prices(db, input)).toMatchObject({ revision: null, current: undefined });
  });

  it("offline asks neither the menu nor availability, and upload never rings", () => {
    expect(ORDER_CHANNELS.offline.steps).not.toContain("state");
    expect(ORDER_CHANNELS.offline.steps).not.toContain("lines");
    expect(guardOrder({ channel: "upload", restaurantId: "r" }).rings).toBe(false);
    expect(guardOrder({ channel: "offline", restaurantId: "r" }).rings).toBe(true);
  });
});
