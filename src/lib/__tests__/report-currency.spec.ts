import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as React from "react";

const state = vi.hoisted(() => ({
  rows: {} as Record<string, Record<string, unknown>[]>, failed: "", afterSalesRead: () => {},
  todaysShiftViews: vi.fn(async () => []),
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ from: query, rpc }) }));
vi.mock("@/lib/page-guard", () => ({ requireManager: async () => ({ restaurant: { id: "r", currency: "USD", timezone: "UTC" } }) }));
vi.mock("@/lib/i18n/server", () => ({ getLocale: async () => "en" }));
vi.mock("@/lib/saldo/staff-visibility", () => ({ staffCanOfferSaldo: async () => false }));
vi.mock("@/lib/plan-server", () => ({ getPlan: async () => null }));
vi.mock("@/lib/cash-shift-server", () => ({ todaysShiftViews: state.todaysShiftViews }));
vi.mock("@/components/ui/ConfirmDialog.react-component", () => ({ ConfirmProvider: () => null }));
vi.mock("@/components/dashboard/analytics/AnalyticsView.react-component", () => ({ default: () => null }));

function rpc(name: string, args: { p_restaurant: string; p_currency: string | null; p_from: string; p_to: string }) {
  if (name === "analytics_sales_v1") return query("orders", state.afterSalesRead)
    .eq("restaurant_id", args.p_restaurant).eq("currency", args.p_currency)
    .eq("paid", true).neq("status", "cancelled").gte("created_at", args.p_from).lt("created_at", args.p_to);
  if (name === "order_return_events_v1") {
    const q = query("return_events").eq("restaurant_id", args.p_restaurant);
    return args.p_currency ? q.eq("currency", args.p_currency) : q;
  }
  if (name === "terminal_deposit_ledger_v1") return query("terminal_ledger");
  return Promise.resolve({ data: [], error: null });
}

function query(table: string, onRead?: () => void) {
  const filters: ((row: Record<string, unknown>) => boolean)[] = [];
  let offset = 0;
  let columns = "*";
  const result = () => {
    const data = (state.rows[table] ?? []).filter(row => filters.every(f => f(row)));
    return { data: data.slice(offset, offset + 2).map(row => columns === "*" ? row
      : Object.fromEntries(columns.split(",").map(c => [c.trim(), row[c.trim()]]))),
    count: data.length, error: state.failed === table ? { message: "read failed" } : null };
  };
  const q = {
    select: (s: string) => { columns = s; return q; },
    eq: (k: string, v: unknown) => { filters.push(row => row[k] === v); return q; },
    neq: (k: string, v: unknown) => { filters.push(row => row[k] !== v); return q; },
    is: (k: string, v: unknown) => { filters.push(row => (row[k] ?? null) === v); return q; },
    not: (k: string) => { filters.push(row => row[k] != null); return q; },
    in: (k: string, vs: unknown[]) => { filters.push(row => vs.includes(row[k])); return q; },
    gte: (k: string, v: string) => { filters.push(row => row[k] != null && String(row[k]) >= v); return q; },
    lt: (k: string, v: string) => { filters.push(row => String(row[k]) < v); return q; },
    lte: (k: string, v: string) => { filters.push(row => String(row[k]) <= v); return q; },
    order: () => q, or: () => q,
    range: (a: number) => { offset = a; return q; },
    single: async () => ({ ...result(), data: result().data[0] }),
    then: (resolve: (v: unknown) => unknown) => {
      onRead?.();
      return Promise.resolve(result()).then(resolve);
    },
  };
  return q;
}

const { default: AnalyticsPage } = await import("@/app/dashboard/analytics/page");
const { readCosts } = await import("@/lib/costs/server");
const { feesKeptSince } = await import("@/lib/report-fees");
const { withOrderCurrency } = await import("@/lib/log-money");
const now = new Date("2026-10-21T18:00:00Z");
beforeEach(() => {
  vi.stubGlobal("React", React);
  state.failed = "";
  state.afterSalesRead = () => {};
  state.todaysShiftViews.mockClear();
  state.rows = { restaurants: [{ id: "r", currency: "USD", tax_pct: 0, terminal_fee_pct: 0 }] };
});
afterEach(() => vi.useRealTimers());

it("keeps the charts, the corte and its label on the same local day when a read crosses midnight", async () => {
  vi.useFakeTimers();
  const started = new Date("2026-11-25T23:59:59.900Z");
  vi.setSystemTime(started);
  const placed = "2026-11-25T23:00:00.000Z";
  state.rows.orders = [{ id: "sale", restaurant_id: "r", currency: "USD", paid: true, status: "completed",
    total: 200, tip: 0, service_fee: 0, items: [], created_at: placed }];
  state.rows.payments = [
    { id: "today", restaurant_id: "r", currency: "USD", actor_email: "till", amount: 200, method: "cash", created_at: placed },
    { id: "tomorrow", restaurant_id: "r", currency: "USD", actor_email: "till", amount: 90, method: "cash", created_at: "2026-11-26T00:00:00.000Z" },
    { id: "foreign-today", restaurant_id: "r", currency: "MXN", actor_email: "till", amount: 30, method: "cash", created_at: placed },
    { id: "foreign-tomorrow", restaurant_id: "r", currency: "MXN", actor_email: "till", amount: 40, method: "cash", created_at: "2026-11-26T00:00:00.000Z" },
  ];
  state.afterSalesRead = () => vi.setSystemTime(new Date("2026-11-26T00:00:00.500Z"));
  const page = await AnalyticsPage({ searchParams: Promise.resolve({ period: "today" }) });
  expect(page.props.children.props).toMatchObject({
    dayLabel: "Wednesday, November 25, 2026", data: { revenue: 200, byDay: [{ revenue: 200 }] },
    corte: { totals: { cash: 200 }, otherCurrencies: [{ currency: "MXN", cash: 30, card: 0 }] },
  });
  expect(state.todaysShiftViews).toHaveBeenCalledWith(
    "r", new Date("2026-11-25T00:00:00Z"), new Date("2026-11-26T00:00:00Z"), started,
  );
});

it("I8: MX$100 plus US$10 account debt is US$10 in the USD corte", async () => {
  state.rows.orders = ["MXN", "USD"].map(currency => ({
    restaurant_id: "r", currency, account_id: currency, total: currency === "MXN" ? 100 : 10,
    paid: false, written_off: false, status: "completed",
  }));
  const page = await AnalyticsPage({ searchParams: Promise.resolve({}) });
  expect(page.props.children.props.corte.accountsOwed).toBe(10);
});

it("I8: foreign and unverified log amounts cannot enter current-currency adjustments", async () => {
  state.rows.user_logs = [
    { restaurant_id: "r", action: "discounted", detail: "amount=100 currency=MXN" },
    { restaurant_id: "r", action: "discounted", detail: "amount=10 currency=USD" },
    { restaurant_id: "r", action: "written_off", detail: "amount=80" },
  ].map(row => ({ ...row, entity: row.action === "written_off" ? "bill" : "discount", created_at: new Date().toISOString() }));
  state.rows.orders = ["MXN", "USD"].map(currency => ({ id: currency, restaurant_id: "r", currency,
    discount: currency === "MXN" ? 100 : 10, coupon_code: null, promo_detail: null,
    status: "completed", created_at: new Date().toISOString() }));
  const page = await AnalyticsPage({ searchParams: Promise.resolve({}) });
  expect(page.props.children.props.corte).toMatchObject({ discounted: 10, writtenOff: 0 });
  expect(page.props.children.props.corte.unverifiedAdjustments).toBe(1);
});

it("I10: an old MX$10 platform fee cannot create a 10% rate on US$100 cash", async () => {
  state.rows.payments = [{ restaurant_id: "r", currency: "USD", amount: 100, method: "cash", created_at: now.toISOString() }];
  state.rows.platform_fees = [{ restaurant_id: "r", status: "taken", cents: 1000, refunded_cents: 0,
    stripe_payment_intent: "pi_mxn", settled_at: now.toISOString() }];
  state.rows.diner_checkouts = [{ restaurant_id: "r", currency: "MXN", stripe_payment_intent: "pi_mxn" }];
  const view = await readCosts("r", now);
  expect(view.fees.takings).toBe(100);
  expect(view.fees.fees).toBe(0);
  expect(view.fees.rate).toBe(0);
});

it("uses only the same restaurant's charge currency, net of returned fees", async () => {
  state.rows.platform_fees = ["usd", "mxn", "unknown", "foreign", null].map(intent => ({
    restaurant_id: "r", status: "taken", cents: "1000", refunded_cents: "250",
    stripe_payment_intent: intent, settled_at: now.toISOString(),
  }));
  state.rows.diner_checkouts = [
    { restaurant_id: "r", stripe_payment_intent: "usd", currency: "USD" },
    { restaurant_id: "r", stripe_payment_intent: "mxn", currency: "MXN" },
    { restaurant_id: "other", stripe_payment_intent: "foreign", currency: "USD" },
  ];
  expect(await feesKeptSince("r", "2026-10-01", "USD")).toEqual({ kept: 7.5, unverified: 3 });
});

it("pages fees and chunks charge evidence without counting receipts again", async () => {
  state.rows.platform_fees = Array.from({ length: 151 }, (_, i) => ({
    restaurant_id: "r", status: "taken", cents: 1, refunded_cents: 0,
    stripe_payment_intent: `pi_${i}`, settled_at: now.toISOString(),
  }));
  state.rows.diner_checkouts = state.rows.platform_fees.map(f => ({
    restaurant_id: "r", stripe_payment_intent: f.stripe_payment_intent, currency: "USD",
  }));
  expect(await feesKeptSince("r", "2026-10-01", "USD")).toEqual({ kept: 1.51, unverified: 0 });
});

it.each(["platform_fees", "diner_checkouts", "payments", "orders"])("refuses a partial report when %s cannot be read", async table => {
  state.rows.platform_fees = [{ restaurant_id: "r", status: "taken", cents: 1000, refunded_cents: 0,
    stripe_payment_intent: "pi_1", settled_at: now.toISOString() }];
  state.failed = table;
  await expect(readCosts("r", now)).rejects.toThrow("read failed");
});

it("reads final food revenue for both the costs and analytics pages", async () => {
  const at = new Date().toISOString();
  state.rows.orders = [{ id: "dish-sale", restaurant_id: "r", currency: "USD", paid: true, status: "completed",
    items: [{ itemId: "dish", name: "Dish", price: 100, qty: 1, mods: {} }],
    subtotal: 100, total: 110, service_fee: 10, tip: 20, tax_pct: 0, created_at: at }];
  expect((await readCosts("r", new Date())).period.uncosted).toBe(80);
  const page = await AnalyticsPage({ searchParams: Promise.resolve({}) });
  expect(page.props.children.props.data.topProducts[0].revenue).toBe(80);
});

it("writes original order currency into new activity, leaving mixed or missing scopes unverified", async () => {
  state.rows.orders = [{ id: "mxn", restaurant_id: "r", currency: "MXN" }, { id: "usd", restaurant_id: "r", currency: "USD" }];
  expect(await withOrderCurrency("amount=100", "r", ["mxn"])).toBe("amount=100 currency=MXN");
  expect(await withOrderCurrency("amount=110", "r", ["mxn", "usd"])).toBe("amount=110");
  expect(await withOrderCurrency("amount=100", "r", ["missing"])).toBe("amount=100");
  expect(await withOrderCurrency("amount=100", "other", ["mxn"])).toBe("amount=100");
});

it("keeps an activity write available when its currency evidence cannot be read", async () => {
  state.failed = "orders";
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    expect(await withOrderCurrency("amount=100", "r", ["sale"])).toBe("amount=100");
    expect(log).toHaveBeenCalled();
  } finally {
    log.mockRestore();
  }
});

it("counts an approved discount once while leaving ingredient waste and duplicate-charge returns out", async () => {
  state.rows.user_logs = [
    { entity: "discount", action: "approved", detail: "amount=20 currency=USD" },
    { entity: "costs", action: "written_off", detail: "amount=40 currency=USD" },
    { entity: "bill", action: "refunded", detail: "amount=100 why=paid_twice" },
  ].map(row => ({ ...row, restaurant_id: "r", created_at: new Date().toISOString() }));
  state.rows.orders = [{ id: "staff-sale", restaurant_id: "r", currency: "USD", promo_detail: null }];
  state.rows.coupon_redemptions = [{ order_id: "staff-sale", restaurant_id: "r", amount: 20,
    confirmed_at: new Date().toISOString() }];
  const page = await AnalyticsPage({ searchParams: Promise.resolve({}) });
  expect(page.props.children.props.corte).toMatchObject({ discounted: 20, writtenOff: 0, refunded: 0, unverifiedAdjustments: 0 });
});


it("S9 F3: checkout coupon survives without any discount activity log", async () => {
  state.rows.orders = [{ id: "coupon-sale", restaurant_id: "r", currency: "USD", paid: true, status: "completed",
    items: [], total: 80, service_fee: 0, tip: 0, discount: 20, coupon_code: "SAVE",
    promo_detail: { item: 0, promos: 0, coupon: 20 }, created_at: new Date().toISOString() }];
  state.rows.payments = [{ restaurant_id: "r", currency: "USD", actor_email: null,
    amount: 80, method: "card", created_at: new Date().toISOString() }];
  const page = await AnalyticsPage({ searchParams: Promise.resolve({}) });
  expect(page.props.children.props.corte.discounted).toBe(20);
  expect(page.props.children.props.corte).toMatchObject({ online: 80, refunded: 0, writtenOff: 0 });
  expect(page.props.children.props.data.revenue).toBe(80);
});

it("S9 F3: staff discount survives a failed later activity insert", async () => {
  state.rows.orders = [{ id: "old-sale", restaurant_id: "r", currency: "USD", paid: false, status: "received",
    discount: 20, coupon_code: "STAFF", promo_detail: null, created_at: "2020-01-01T00:00:00Z" }];
  state.rows.coupon_redemptions = [{ id: "redemption", restaurant_id: "r", order_id: "old-sale", amount: 20,
    confirmed_at: new Date().toISOString() }];
  const page = await AnalyticsPage({ searchParams: Promise.resolve({}) });
  expect(page.props.children.props.corte.discounted).toBe(20);
});
