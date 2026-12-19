import { expect, it } from "vitest";
import { computeAnalytics } from "@/lib/analytics";
import { readAnalyticsOrders } from "@/lib/analytics-read";
import { corteFrom, type CortePayment } from "@/lib/corte";
import { readCorteAdjustments } from "@/lib/corte-adjustments";
import { logDetail } from "@/lib/log-detail";
import { readDigestFigures } from "../digest-figures";
import { digestMail } from "../digest-mail";
import type { RecoveryContext } from "../job";

const restaurant = { restaurant_id: "r", currency: "MXN", timezone: "America/Tijuana", digest_day: "2026-11-01" };
const now = new Date("2026-11-02T15:00:00Z");
const start = "2026-11-01T07:00:00.000Z";
const end = "2026-11-02T08:00:00.000Z";
const common = { restaurant_id: "r", currency: "MXN" };
const date = { created_at: start };
const line = (name: string, price: number, qty: number) => ({ name, itemId: name, price, qty });
const sale = { ...common, ...date, paid: true, status: "completed", checkout_discount_at: null,
  table_id: null, table_label: null as string | null, service_fee: 0, tip: 0, items: [], total: 10 };
const debt = { ...sale, paid: false, written_off: false, charged_at: null };
const stockout = { ...common, ...date, item_id: "1", name: "Mezcal <joven>" };
const orderRows = [
  { ...sale, id: "a", total: 80, tip: 5, table_label: "Removed table", items: [line("Tacos", 20, 3), line("Agua", 10, 2)],
    promo_detail: { item: 5, promos: 10 } },
  { ...sale, id: "b", created_at: "2026-11-02T07:59:59.999Z", total: 35, items: [line("Tacos", 20, 1), line("Pan", 10, 1), line("Flan", 5, 1)] },
  { ...sale, id: "prev", created_at: "2026-10-25T07:00:00.000Z", total: 100 },
  { ...sale, id: "end", created_at: end, total: 900 },
  { ...sale, id: "cancelled", status: "cancelled", total: 800 },
  { ...sale, id: "other-currency", currency: "USD", total: 700 },
  { ...sale, id: "other-restaurant", restaurant_id: "other", total: 600 },
  { ...debt, id: "debt-1", account_id: "open", total: 10.25 },
  { ...debt, id: "debt-2", account_id: "open", total: 12.75 },
  { ...debt, id: "debt-3", account_id: "open", currency: "USD", total: 3 },
  { ...debt, id: "debt-4", account_id: "closed", total: 500 },
  { ...debt, id: "debt-5", account_id: "open", total: 400, written_off: true },
];
const event = { ...common, succeeded_at: start, kind: "return", operation_id: "refund-1", amount_cents: 200,
  historical_log_id: null, source: "stripe", payout_actor: null };
const tables = {
  payments: [
    { ...common, ...date, actor_email: null, amount: 50, method: "card" },
    { ...common, ...date, actor_email: "till", amount: 15, method: "card" },
    { ...common, ...date, actor_email: "till", amount: 50, method: "cash" },
    { ...common, created_at: end, actor_email: "till", amount: 700, method: "cash" },
  ],
  order_adjustments: [{ ...common, kind: "return", order_id: "a", previous_total: 95, resulting_total: 80,
    previous_tip: 5, resulting_tip: 5, previous_service_fee: 0, resulting_service_fee: 0 }],
  order_return_events_v1: [
    { ...event, id: "return-1" },
    { ...event, id: "return-2", amount_cents: 300 },
    { ...event, id: "return-3", operation_id: "refund-2", kind: "cancel", amount_cents: 1000 },
    { ...event, id: "return-4", succeeded_at: end },
  ],
  user_logs: [],
  coupon_redemptions: [{ ...common, order_id: "a", amount: 5, confirmed_at: start }],
  customer_accounts: [{ ...common, id: "open", status: "open" }, { ...common, id: "closed", status: "closed" }],
  discount_requests: [{ ...common, status: "pending" }, { ...common, status: "approved" }],
  write_off_requests: [{ ...common, status: "pending" }, { ...common, status: "pending" }],
  offline_sale_queue: [
    { ...common, approved_at: null, resolved_at: null }, { ...common, approved_at: start, resolved_at: null },
    { ...common, approved_at: null, resolved_at: start },
  ],
  refunds_due: [{ ...common, refunded_at: null }, { ...common, refunded_at: start }],
  menu_stockouts: [
    stockout, stockout, { ...stockout, item_id: "2", name: "Pan" },
    { ...stockout, created_at: end, item_id: "3", name: "After midnight" },
  ],
} satisfies Record<string, Record<string, unknown>[]>;

function fixture(orders = orderRows, overrides: Record<string, Record<string, unknown>[]> = {}) {
  const data: Record<string, Record<string, unknown>[]> = { orders, ...tables, ...overrides };
  const reads: string[] = [];
  function query(table: string, initial = data[table]) {
    reads.push(table);
    if (!initial) throw new Error(`Unexpected table ${table}`);
    let rows = [...initial];
    function filter(key: string, test: (value: unknown) => boolean) {
      rows = rows.filter(r => test(r[key]));
      return q;
    }
    const q = {
      select: () => q, order: () => q,
      eq: (key: string, value: unknown) => filter(key, v => v === value),
      neq: (key: string, value: unknown) => filter(key, v => v !== value),
      is: (key: string, value: unknown) => filter(key, v => v === value),
      not: (key: string, _op: string, value: unknown) => filter(key, v => v != null && v !== value),
      in: (key: string, values: unknown[]) => filter(key, v => values.includes(v)),
      gte: (key: string, value: string) => filter(key, v => typeof v === "string" && v >= value),
      lt: (key: string, value: string) => filter(key, v => typeof v === "string" && v < value),
      range: (from: number, to: number) => { page = [from, to + 1]; return q; },
      then: (resolve: (value: unknown) => void) => resolve({ data: rows.slice(...page), count: rows.length, error: null }),
    };
    let page: [number, number?] = [0];
    return q;
  }
  function rpc(name: string, args: { p_restaurant: string; p_currency: string | null; p_from: string; p_to: string }) {
    if (name === "analytics_sales_v1") {
      const sales = orders.map(order => {
        const accountId = "account_id" in order ? order.account_id : null;
        const linked = (data.payment_allocations ?? []).filter(a => a.order_id === order.id && a.restaurant_id === order.restaurant_id);
        const receipts = data.payments.filter(p => accountId && p.account_id === accountId && p.restaurant_id === order.restaurant_id
          && p.currency === order.currency && linked.some(a => a.payment_id === p.id));
        const sale_at = receipts.map(p => String(p.created_at)).sort()[0] ?? order.created_at;
        return { ...order, sale_at };
      });
      return query(name, sales).eq("restaurant_id", args.p_restaurant).eq("currency", args.p_currency)
        .eq("paid", true).neq("status", "cancelled").gte("sale_at", args.p_from).lt("sale_at", args.p_to);
    }
    const q = query(name).eq("restaurant_id", args.p_restaurant);
    return args.p_currency ? q.eq("currency", args.p_currency) : q;
  }
  const db = { from: query, rpc } as unknown as RecoveryContext["db"];
  return { db, reads };
}

it("uses Analytics and Accounts figures within a 25-hour local day and keeps currencies separate", async () => {
  const { db } = fixture();
  const figures = await readDigestFigures(db, restaurant, now);
  expect(figures).toMatchObject({
    day: new Date(start), sales: 125, salesChange: 25, count: 2, avgTicket: 62.50, dineIn: 1, toGo: 1,
    card: 50, cash: 50, saldo: 0, tips: 5, discounts: 20, refunds: { count: 2, amount: 15 },
    attention: { discounts: 1, writeOffs: 2, offline: 1, due: 1,
      accounts: { count: 1, balances: [{ amount: 23, currency: "MXN" }, { amount: 3, currency: "USD" }] },
      stockouts: ["Mezcal <joven>", "Pan"] },
  });
  expect(figures?.dishes.map(({ name, qty }) => [name, qty])).toEqual([["Tacos", 4], ["Agua", 2], ["Pan", 1]]);
});

it("skips zero revenue without reading the register or attention queues", async () => {
  const { db, reads } = fixture([{ ...sale, id: "comp", total: 0 }]);
  await expect(readDigestFigures(db, restaurant, now)).resolves.toBeNull();
  expect(new Set(reads)).toEqual(new Set(["analytics_sales_v1", "order_adjustments"]));
});

it.each([
  ["en", "How yesterday went", "Needs your attention", "vs. last Sunday", "you opted in as a manager"],
  ["es", "Así te fue ayer", "Necesita tu atención", "vs. el domingo pasado", "eres dueño de"],
] as const)("renders the approved sections, links and readable figures in %s", async (locale, title, attention, compare, footer) => {
  const { db } = fixture();
  const figures = await readDigestFigures(db, restaurant, now);
  if (!figures) throw new Error("Expected digest figures");
  const mail = digestMail(figures, { ...restaurant, name: "Bistro <Demo>", locale, owner: locale === "es",
    dashboard: "https://test/dashboard", stop: "https://test/digest/opt-out", oneClick: "https://test/api/digest/opt-out" });
  expect(mail.subject).toContain(title);
  for (const text of [attention, compare, footer, "MX$125", "MX$23 · $3", "https://test/digest/opt-out", "Tacos"]) {
    expect(mail.html).toContain(text);
    expect(mail.text).toContain(text);
  }
  expect(mail.html).toContain("Bistro &lt;Demo&gt;");
  expect(mail.html).toContain("Mezcal &lt;joven&gt;");
  expect(mail.headers).toEqual({
    "List-Unsubscribe": "<https://test/api/digest/opt-out>",
    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
  });
});

it("nets cash handed back from a drawer exactly as the Analytics corte does", async () => {
  // MX$100 collected in cash, MX$30 of it returned from that same drawer.
  const payments = [{ ...common, ...date, actor_email: "till", amount: 100, method: "cash" }];
  const cashReturn = { ...event, id: "cash-return", amount_cents: 3000, source: "cash", payout_actor: "till", historical_log_id: null };
  const { db } = fixture(orderRows, { payments, order_return_events_v1: [cashReturn] });
  const figures = await readDigestFigures(db, restaurant, now);
  const corte = corteFrom(payments as CortePayment[], (await readCorteAdjustments(db, "r", "MXN", start, end)).verified);
  expect(corte.totals.cash).toBe(70);
  expect(figures).toMatchObject({ cash: corte.totals.cash, card: corte.totals.card + corte.online });
  expect(figures?.cash).toBe(70);
});

it("nets a logged cash refund from the drawer too, as the corte reads the activity log", async () => {
  const payments = [{ ...common, ...date, actor_email: "till", amount: 100, method: "cash" }];
  const refundLog = { restaurant_id: "r", created_at: start, entity: "order", action: "refunded",
    detail: logDetail({ amount: "30.00", method: "cash", collector: "till", currency: "MXN" }) };
  const { db } = fixture(orderRows, { payments, order_return_events_v1: [], user_logs: [refundLog] });
  const adjustments = await readCorteAdjustments(db, "r", "MXN", start, end);
  expect(adjustments.verified).toHaveLength(1);
  expect((await readDigestFigures(db, restaurant, now))?.cash).toBe(corteFrom(payments as CortePayment[], adjustments.verified).totals.cash);
});

it.each([undefined, "MXN", "USD"])("uses a verified historical cash refund once when the log currency is %s", async logCurrency => {
  const payments = [{ ...common, ...date, actor_email: "till", amount: 100, method: "cash" }];
  const refundLog = { id: "old-log", ...common, ...date, entity: "order", action: "refunded",
    detail: logDetail({ amount: "30.00", method: "cash", collector: "till", currency: logCurrency }) };
  const imported = { ...event, id: "imported", kind: "cancel", amount_cents: 3000,
    source: "cash", payout_actor: "till", historical_log_id: refundLog.id };
  const { db } = fixture(orderRows, { payments, user_logs: [refundLog], order_return_events_v1: [imported] });
  const adjustments = await readCorteAdjustments(db, "r", "MXN", start, end);
  expect(adjustments.unverified).toBe(0);
  expect(corteFrom(payments as CortePayment[], adjustments.verified)).toMatchObject({ totals: { cash: 70 }, refunded: 30 });
  expect((await readDigestFigures(db, restaurant, now))?.cash).toBe(70);
  expect(await readCorteAdjustments(db, "r", "USD", start, end)).toEqual({ verified: [], unverified: 0 });
});

it("only counts a paid tab in Analytics and the digest on its collection day", async () => {
  const placed = "2026-10-30T06:55:00.000Z";
  const tab = { ...sale, id: "tab-order", account_id: "open", created_at: placed, charged_at: "2026-10-30T08:00:00.000Z",
    total: 120, tip: 20, items: [line("Tacos", 50, 2)] };
  const { db } = fixture([tab], {
    payments: [{ ...common, id: "collection", account_id: "open", ...date, actor_email: "till", amount: 120, method: "cash" }],
    payment_allocations: [{ ...common, payment_id: "collection", order_id: tab.id, amount: 120, tip: 20 }],
    order_return_events_v1: [],
  });
  await expect(readDigestFigures(db, restaurant, now)).resolves.toMatchObject({
    sales: 100, tips: 20, cash: 120, count: 1, dishes: [{ name: "Tacos", qty: 2 }],
  });
  const orders = await readAnalyticsOrders(db, "r", "MXN", start, end);
  const chart = computeAnalytics(orders, "today", restaurant.timezone, new Date(start));
  expect(chart.byDay).toEqual([{ label: expect.any(String), revenue: 100 }]);
  expect(chart.byHour.filter(hour => hour.count > 0)).toEqual([{ hour: 0, count: 1 }]);
  await expect(readDigestFigures(db, { ...restaurant, digest_day: "2026-10-29" }, new Date("2026-10-30T14:00:00Z"))).resolves.toBeNull();
  await expect(readDigestFigures(db, { ...restaurant, digest_day: "2026-10-30" }, new Date("2026-10-31T14:00:00Z"))).resolves.toBeNull();
});
