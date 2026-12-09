import { billAmounts } from "@/lib/bill-amounts";
import { ordersTipBase, splitTipBase, tipFromPercent } from "@/lib/tip-base";
import type { Order } from "@/lib/types";
import { beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
const state = vi.hoisted(() => ({
  orders: [{ id: "o1", tip: 0, total: 100, service_fee: 0, collected: 0, collected_tip: 0, currency: "MXN", diner: "d1", paid: false, created_at: "2026-10-20T10:00:00Z", items: [] }],
  principal: 100,
  savedTip: 0,
  tipSaveFails: false,
  accountAmount: 100,
  orderFee: 0.75,
  shareNo: 1,
  prior: null as { url: string; metadata: { settle_tip: string }; amount_total: number } | null,
  priorIds: ["o1"],
  reserve: vi.fn(async () => ({ id: null, cents: 0 })),
  couponLimited: vi.fn(async () => false),
  record: vi.fn<(...args: unknown[]) => Promise<void>>(async () => {}),
  create: vi.fn(async () => ({ id: "cs_test", url: "https://stripe.test" })),
}));
vi.mock("@/lib/table-membership", () => ({ tableMember: async () => ({ id: "d1", sessionId: "t1", restaurantId: "r1", tableId: "t1", closed: false }) }));
vi.mock("stripe", () => ({ default: class { checkout = { sessions: { create: state.create } }; } }));
vi.mock("@/lib/api-error", () => ({ apiError: async (error: string, status = 400) => Response.json({ error }, { status }) }));
vi.mock("@/lib/rate-limit", () => ({ isCouponGuessLimited: state.couponLimited, isRoomLimited: async () => false, isTableLimited: async () => false, isRateLimited: async () => false, clientKey: () => "test" }));
vi.mock("@/lib/table-session", () => ({ staffOpenedBill: async () => false }));
vi.mock("@/lib/split-service", () => ({ splitInProgress: async () => false }));
vi.mock("@/lib/plan-server", () => ({ getPlan: async () => ({ limits: { order_fee: state.orderFee } }) }));
vi.mock("@/lib/platform-fee", () => ({ NO_FEE: { id: null, cents: 0 }, reserveFee: state.reserve, reserveFeeCents: state.reserve, feeMetadata: () => ({}), releaseFee: async () => {}, stripeRefusedOutright: () => false, attachFeeSession: async () => {}, feeRefOpen: async () => false }));
vi.mock("@/lib/payment-coverage", () => ({ PaymentAttributionRequired: class extends Error {}, paymentCoverage: async () => new Map(), paymentCoverageDetails: async () => new Map() }));
vi.mock("@/lib/bill-data", () => ({ fetchTableBill: async () => state.orders }));
vi.mock("@/lib/table-bill", async original => ({ ...await original<typeof import("@/lib/table-bill")>(), billWindowStart: () => new Date("2026-10-20T04:00:00Z"), MAX_BILL_ORDERS: 200, tableBill: () => ({ total: 100 }) }));
vi.mock("@/lib/diner-attempt", async original => {
  const { DinerQuoteChanged, matchesDinerScope } = await original<typeof import("@/lib/diner-attempt")>();
  return {
  DinerQuoteChanged, matchesDinerScope,
  DinerSplitLocked: class extends Error {},
  DinerAttemptRejected: class extends Error {},
  DinerCouponChanged: class extends Error {},
  DinerScopeBusy: class extends Error {},
  resumeDinerAttempt: async (_stripe: unknown, _restaurant: string, scope: string, check?: import("@/lib/diner-attempt").MatchDinerQuote) => {
    if (state.prior && check && !await check({
      id: "attempt", restaurant_id: "r1", currency: "MXN", stripe_account_id: "acct_1",
      order_ids: state.priorIds, amount_cents: state.prior.amount_total, stripe_session_id: null, idempotency_key: "saved",
      stripe_params: { metadata: { settle_coupon: "", settle_discount: "0", ...state.prior.metadata,
        ...(scope.startsWith("account:") ? { account_checkout: "ac1" } : {}) } },
    })) throw new DinerQuoteChanged();
    return state.prior;
  },
  openDinerAttempt: async (_stripe: unknown, params: unknown, quote: unknown) => {
    const session = await (state.create as (...args: unknown[]) => Promise<unknown>)(params, {});
    await state.record(session, quote, () => {});
    const p = params as { metadata: { settle_tip?: string }; line_items: { price_data: { unit_amount: number } }[] };
    return { ...session as object, metadata: p.metadata, amount_total: p.line_items[0].price_data.unit_amount };
  },
  };
});
vi.mock("@/lib/diner-checkout", () => ({ recordDinerCheckout: state.record }));
vi.mock("@/lib/accounts", () => ({ normalizeCode: () => "account-code" }));
vi.mock("@/lib/accounts-server", () => ({ accountByCode: async () => ({ id: "a1", restaurant_id: "r1", name: "Diner" }) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ rpc: async (name: string, args: { p_tip?: number }) => ({
  data: name === "account_statement_v1" ? { orders: state.orders } : { outcome: "open", checkout: "ac1", amount: state.accountAmount, tip: args.p_tip ?? 0 },
  error: null,
}), from: (table: string) => {
  const b: Record<string, unknown> = {};
  let offset = 0;
  let updating = false;
  let cutoff = "";
  b.gte = (_field: string, value: string) => { cutoff = value; return b; };
  b.range = (from: number) => { offset = from; return b; };
  b.order = () => b;
  let ids: string[] | null = null;
  b.in = (_field: string, values: string[]) => { ids = values; return b; };
  b.update = (value: { tip?: number }) => { updating = true; if (table === "account_checkouts" && value.tip !== undefined) state.savedTip = value.tip; return b; };
  for (const m of ["select", "eq", "lte", "is", "neq"]) b[m] = () => b;
  const data = () => table === "restaurants" ? { id: "r1", currency: "USD", stripe_account_id: "acct_1", stripe_charges_enabled: true }
    : table === "bill_splits" ? { id: "s1", order_ids: state.orders.filter(o => o.created_at <= "2026-10-20T11:00:00Z").map(o => o.id), restaurant_id: "r1", session_id: "t1", status: "locked", locked_at: "2026-10-20T11:00:00Z", shares: 2, amount: 100, food_principal: state.principal }
    : table === "account_checkouts" ? { order_ids: state.orders.map(o => o.id), amount: state.accountAmount, tip: state.savedTip }
    : table === "bill_split_claims" ? { share_no: state.shareNo, amount: 50, paid_at: null }
    : table === "table_sessions" ? { id: "t1" } : offset > 0 ? [] : state.orders.filter(o => (!ids || ids.includes(o.id)) && (!cutoff || o.created_at >= cutoff));
  b.single = b.maybeSingle = async () => ({ data: data(), error: table === "account_checkouts" && updating && state.tipSaveFails ? { message: "save failed" } : null });
  b.then = (resolve: (r: unknown) => void) => Promise.resolve({ data: data(), error: null }).then(resolve);
  return b;
} }) }));
const bill = await import("@/app/api/bill/pay/route");
const split = await import("@/app/api/split/pay/route");
const account = await import("@/app/api/account/pay/route");
beforeEach(() => { state.savedTip = 0; state.tipSaveFails = false; state.accountAmount = 100; state.prior = null; state.orderFee = 0.75; state.shareNo = 1; state.principal = 100; state.reserve.mockClear(); state.create.mockClear(); state.record.mockReset().mockResolvedValue(undefined); state.orders = [{ id: "o1", tip: 0, total: 100, service_fee: 0, collected: 0, collected_tip: 0, currency: "MXN", diner: "d1", paid: false, created_at: "2026-10-20T10:00:00Z", items: [] }]; });
const request = (overrides: Record<string, unknown> = {}) => new NextRequest("http://localhost/pay", { method: "POST", body: JSON.stringify({
  c: "account-code", expected: 100, restaurantId: "r1", tableId: "t1", orderIds: state.orders.map(o => o.id), splitId: "s1", sessionId: "t1", diner: "d1", ownOrderIds: ["o1", "o2"],
  ...overrides,
}) });
it("blocks a coupon lookup when its counter refuses and still opens a bill payment without a coupon", async () => {
  state.couponLimited.mockClear().mockResolvedValueOnce(true);
  expect((await bill.POST(request({ couponCode: "ABC-123" }))).status).toBe(429);
  expect(state.create).not.toHaveBeenCalled();
  expect((await bill.POST(request())).status).toBe(200);
  expect(state.couponLimited).toHaveBeenCalledOnce();
});

it.each([["bill", bill.POST], ["split", split.POST], ["account", account.POST]] as const)("%s charges original MXN after settings switch to USD", async (_name, post) => {
  expect((await post(request())).status).toBe(200);
  expect(state.record).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ currency: "MXN", stripeAccount: "acct_1", orderIds: ["o1"] }), expect.any(Function));
  expect(state.create).toHaveBeenCalledWith(expect.objectContaining({ line_items: [expect.objectContaining({ price_data: expect.objectContaining({ currency: "mxn" }) })] }), expect.anything());
});
it.each([["bill", bill.POST], ["split", split.POST], ["account", account.POST]] as const)("%s refuses a scope mixing currencies before charging", async (_name, post) => {
  state.orders.push({ ...state.orders[0], id: "o2", currency: "USD" });
  const result = await post(request());
  expect(result.status).toBe(409);
  expect(await result.json()).toEqual({ error: "apiErr.mixedCurrencies" });
  expect(state.create).not.toHaveBeenCalled();
});

it("split refuses a later USD order beside a frozen MXN share", async () => {
  state.orders.push({ ...state.orders[0], id: "o2", currency: "USD", created_at: "2026-10-20T12:00:00Z" });
  expect((await split.POST(request())).status).toBe(409);
  expect(state.create).not.toHaveBeenCalled();
});

it("S21 split charges the MX$55 shown for a fifty-peso share and ten-percent tip", async () => {
  const response = await split.POST(new NextRequest("http://localhost/pay", { method: "POST", body: JSON.stringify({
    restaurantId: "r1", tableId: "t1", sessionId: "t1", splitId: "s1", diner: "d1", ownOrderIds: ["o1"], tipPct: 10,
  }) }));
  expect(response.status).toBe(200);
  expect(state.create).toHaveBeenCalledWith(expect.objectContaining({ line_items: [expect.objectContaining({
    price_data: expect.objectContaining({ currency: "mxn", unit_amount: 5500 }),
  })], metadata: expect.objectContaining({ settle_tip: "5" }) }),expect.anything());
});

it.each([["bill", bill.POST], ["split", split.POST], ["account", account.POST]] as const)("%s returns no payment URL when provenance cannot be saved", async (_name, post) => {
  state.record.mockRejectedValueOnce(new Error("provenance unavailable"));
  const result = await post(request());
  expect(result.status).toBe(502);
  expect(await result.json()).not.toHaveProperty("url");
});

it("bill caps its fee on four pesos of food, excluding four pesos of existing tip", async () => {
  state.orders = [{ ...state.orders[0], total: 8, tip: 4 } as typeof state.orders[number]];
  await bill.POST(new NextRequest("http://localhost/pay", { method: "POST", body: JSON.stringify({ restaurantId: "r1", tableId: "t1", sessionId: "t1", orderIds: ["o1"] }) }));
  expect(state.reserve).toHaveBeenLastCalledWith("r1", expect.anything(), 400, "bill");
});

it("E9 a split's fee slices use frozen food principal, excluding the existing tips", async () => {
  state.principal = 4;
  state.orders = [{ ...state.orders[0], total: 8, tip: 4 }];
  expect((await split.POST(request())).status).toBe(200);
  // MX$4 of food at the five-percent cap: 20 cents for the bill, 10 for this share.
  expect(state.reserve).toHaveBeenLastCalledWith("r1", expect.anything(), 10, "split");
});
it("E11 a valid older sitting's displayed debt remains payable", async () => {
  state.orders = [{ ...state.orders[0], created_at: "2026-10-18T10:00:00Z" }];
  expect((await bill.POST(request())).status).toBe(200);
  expect(state.create).toHaveBeenCalled();
});

it.each([["bill", bill.POST], ["split", split.POST], ["account", account.POST]] as const)("E8 %s reuses its open payment page before reserving another fee", async (name, post) => {
  state.prior = { url: "https://stripe.test/existing", metadata: { settle_tip: "0" }, amount_total: name === "split" ? 5000 : 10000 };
  const response = await post(request());
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ url: state.prior.url });
  expect(state.create).not.toHaveBeenCalled();
  expect(state.reserve).not.toHaveBeenCalled();
});
it.each([
  ["bill tip", bill.POST, { tipAmount: 15 }, 100, "o1"],
  ["account tip", account.POST, { tipPct: 15 }, 100, "o1"],
  ["account balance", account.POST, { expected: 150 }, 150, "o1"],
  ["account order scope", account.POST, {}, 100, "replacement"],
] as const)("refuses to reopen a different %s quote", async (_name, post, body, total, id) => {
  state.prior = { url: "https://stripe.test/existing", metadata: { settle_tip: "0" }, amount_total: 10000 };
  state.orders = [{ ...state.orders[0], id, total }];
  const response = await post(request(body));
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({ error: "apiErr.checkoutQuoteChanged" });
  expect(state.reserve).not.toHaveBeenCalled();
  expect(state.create).not.toHaveBeenCalled();
});
it("E9 account checkout also excludes existing tips from its fee base", async () => {
  state.orders = [{ ...state.orders[0], total: 8, tip: 4 }];
  expect((await account.POST(request())).status).toBe(200);
  expect(state.reserve).toHaveBeenLastCalledWith("r1", expect.anything(), 400, "account");
});
it("E11 a selection outside the displayed sitting asks for review, never says paid", async () => {
  const req = new NextRequest("http://localhost/pay", { method: "POST", body: JSON.stringify({ restaurantId: "r1", tableId: "t1", sessionId: "t1", orderIds: ["foreign"] }) });
  const response = await bill.POST(req);
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({ error: "apiErr.billChanged" });
  expect(state.create).not.toHaveBeenCalled();
});

it.each([[0, 38], [1, 37]])("E9 zero-based share %s carries exactly %s fee cents", async (share, cents) => {
  state.shareNo = share;
  expect((await split.POST(request())).status).toBe(200);
  expect(state.reserve).toHaveBeenLastCalledWith("r1", expect.anything(), cents, "split");
});
it("E8 a zero-fee split still opens the shared durable attempt", async () => {
  state.orderFee = 0;
  expect((await split.POST(request())).status).toBe(200);
  expect(state.record).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ scopeKey: "split:s1:1", foodPrincipal: 100 }), expect.anything());
  expect(state.reserve).not.toHaveBeenCalled();
});

it.each([0, 10, 15, 100])("F6 bill preview and charged tip agree at %s percent with service, old tips and collections", async pct => {
  state.orders = [{ ...state.orders[0], total: 120, service_fee: 10, tip: 10, collected: 35, collected_tip: 5 }];
  const { tableBill } = await vi.importActual<typeof import("@/lib/table-bill")>("@/lib/table-bill");
  const preview = billAmounts(tableBill(state.orders as unknown as Order[], []), "all", null, pct, null);
  // MX$110 of food and service with MX$30 of it paid: MX$100 × 80/110 of food.
  expect(preview.tipBase).toBe(72.73);
  expect((await bill.POST(new NextRequest("http://localhost/pay", { method: "POST", body: JSON.stringify({
    restaurantId: "r1", tableId: "t1", orderIds: ["o1"], tipPct: pct,
  }) }))).status).toBe(200);
  expect(state.create).toHaveBeenCalledWith(expect.objectContaining({
    metadata: expect.objectContaining({ settle_tip: String(preview.tip) }),
    line_items: [expect.objectContaining({ price_data: expect.objectContaining({ unit_amount: Math.round(preview.total * 100) }) })],
  }), expect.anything());
});

it("F6 a split tips its frozen food slice and only this diner's later dishes", async () => {
  state.principal = 110;
  state.orders = [{ ...state.orders[0], total: 120, service_fee: 10, tip: 10 },
    { ...state.orders[0], id: "o2", total: 25, service_fee: 2, tip: 3, created_at: "2026-10-20T12:00:00Z" }];
  const preview = tipFromPercent(splitTipBase(100, 2, [1], ordersTipBase([state.orders[1]])), 10);
  expect(preview).toBe(7);
  expect((await split.POST(new NextRequest("http://localhost/pay", { method: "POST", body: JSON.stringify({
    restaurantId: "r1", tableId: "t1", sessionId: "t1", splitId: "s1", ownOrderIds: ["o2"], tipPct: 10,
  }) }))).status).toBe(200);
  expect(state.create).toHaveBeenCalledWith(expect.objectContaining({ metadata: expect.objectContaining({ settle_tip: String(preview) }) }), expect.anything());
});

it("F6 an account saves and charges the preview tip on its checkout's food", async () => {
  state.orders = [{ ...state.orders[0], total: 120, service_fee: 10, tip: 10 }];
  state.accountAmount = 120;
  const preview = tipFromPercent(ordersTipBase(state.orders), 15);
  expect(preview).toBe(15);
  expect((await account.POST(new NextRequest("http://localhost/pay", { method: "POST", body: JSON.stringify({
    c: "account-code", expected: 120, tipPct: 15,
  }) }))).status).toBe(200);
  expect(state.savedTip).toBe(preview);
  expect(state.create).toHaveBeenCalledWith(expect.objectContaining({ line_items: [expect.objectContaining({
    price_data: expect.objectContaining({ unit_amount: 13500 }),
  })] }), expect.anything());
});

it("F6 an account never opens Stripe when its calculated tip cannot be saved", async () => {
  state.tipSaveFails = true;
  expect((await account.POST(request())).status).toBe(502);
  expect(state.create).not.toHaveBeenCalled();
});

it.each([["bill", bill.POST, 120], ["split", split.POST, 50], ["account", account.POST, 120]] as const)(
  "F6 %s keeps exact tips capped at payable debt, even when that exceeds its food base", async (_name, post, cap) => {
    state.orders = [{ ...state.orders[0], total: 120, service_fee: 10, tip: 10 }];
    state.principal = 110; state.accountAmount = 120;
    expect((await post(new NextRequest("http://localhost/pay", { method: "POST", body: JSON.stringify({
      c: "account-code", expected: 120, restaurantId: "r1", tableId: "t1", orderIds: ["o1"],
      splitId: "s1", sessionId: "t1", tipAmount: 500, tipPct: 15,
    }) }))).status).toBe(200);
    const params = (state.create.mock.calls as unknown[][])[0][0] as { line_items: { price_data: { unit_amount: number } }[] };
    expect(params.line_items[0].price_data.unit_amount).toBe(cap * 200);
  });
