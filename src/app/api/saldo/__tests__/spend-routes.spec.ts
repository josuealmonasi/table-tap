import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  limited: vi.fn(), room: vi.fn(), table: vi.fn(), member: vi.fn(), rpc: vi.fn(), rows: vi.fn(), logged: vi.fn(),
  access: vi.fn(), waiter: vi.fn(), dividing: vi.fn(), bill: vi.fn(), closed: vi.fn(), pages: vi.fn(),
}));
vi.mock("next/server", async original => ({ ...(await original<typeof import("next/server")>()), after: vi.fn() }));
vi.mock("@/lib/rate-limit", () => ({ clientKey: () => "ip", isRateLimited: m.limited, isRoomLimited: m.room, isTableLimited: m.table }));
vi.mock("@/lib/i18n/server", () => ({ getLocale: async () => "en" }));
vi.mock("@/lib/api-guard", () => ({ actingFrontOfHouseMember: m.member }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({
  rpc: m.rpc,
  from: (table: string) => {
    const q: Record<string, unknown> = {};
    for (const step of ["select", "eq", "in", "is", "neq", "limit", "update"]) q[step] = () => q;
    q.maybeSingle = () => m.rows(table);
    q.then = (done: (v: unknown) => unknown) => Promise.resolve(m.rows(table)).then(done);
    return q;
  },
}) }));
vi.mock("@/lib/loyalty/credential", () => ({ codeDigest: () => "d".repeat(64) }));
vi.mock("@/lib/activity-log", () => ({ logEvent: m.logged }));
vi.mock("@/lib/ticket-email", () => ({ drainTicketEmails: vi.fn() }));
vi.mock("@/lib/table-session", () => ({ closeSessionsFor: m.closed, staffOpenedBill: m.waiter }));
vi.mock("@/lib/whole-bill-pages", () => ({ resolveCheckoutPages: m.pages }));
vi.mock("@/lib/collecting-shift", () => ({ collectingShiftId: async () => "shift-1" }));
vi.mock("@/lib/legacy-bill-access", () => ({ ownBillAccess: m.access }));
vi.mock("@/lib/split-service", () => ({ splitInProgress: m.dividing }));
vi.mock("@/lib/bill-data", () => ({ fetchTableBill: m.bill }));

const RESTAURANT = "22222222-2222-4222-8222-222222222222";
const TABLE = "33333333-3333-4333-8333-333333333333";
const ORDER = "44444444-4444-4444-8444-444444444444";
const QUOTE = "55555555-5555-4555-8555-555555555555";
const CODE = "ABCDEFGHJKMN";
const post = (path: string, body: unknown) => new NextRequest(`https://example.test${path}`, { method: "POST", body: JSON.stringify(body) });
const settled = { outcome: "settled", quote_id: QUOTE, order_ids: [ORDER], total_cents: 11000, saldo_cents: 6000, rest_cents: 5000,
  tip_cents: 1000, rest_method: "cash", remaining_cents: 0, payments: [], replayed: false };
const refuse = (code: string) => ({ data: null, error: { message: `saldo_refused:${code}` } });

import { POST as quote } from "../quote/route";
import { POST as collect } from "../collect/route";
import { POST as cancel } from "../cancel/route";
import { POST as pay } from "../pay/route";

beforeEach(() => {
  vi.resetAllMocks();
  for (const limit of [m.limited, m.room, m.table]) limit.mockResolvedValue(false);
  m.member.mockResolvedValue({ restaurantId: RESTAURANT, role: "waiter", email: "w@example.test", userId: "user-1" });
  m.rows.mockImplementation((table: string) => ({ error: null, data: table === "loyalty_cards" ? { id: "card" }
    : table === "saldo_accounts" ? { id: "account" } : table === "orders" ? [{ session_id: "s", table_id: TABLE, table_label: "4" }] : null }));
  m.access.mockResolvedValue({ sessionId: "s" });
  m.waiter.mockResolvedValue(false);
  m.dividing.mockResolvedValue(false);
  m.bill.mockResolvedValue([{ id: ORDER, paid: false }]);
});

describe("POST /api/saldo/quote", () => {
  const bill = { code: CODE, key: "key-123456789", tableId: TABLE, orderIds: [ORDER], tipCents: 1000 };
  it("sends orders, a tip and a ceiling, never an amount owed, and never the code", async () => {
    m.rpc.mockResolvedValue({ data: { quote_id: QUOTE, status: "open", total_cents: 11000, saldo_cents: 6000, rest_cents: 5000,
      tip_cents: 1000, expires_at: "t", replayed: false }, error: null });
    const res = await quote(post("/api/saldo/quote", { ...bill, maxCents: 6000, totalCents: 1 }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ quoteId: QUOTE, saldoCents: 6000, restCents: 5000 });
    expect(m.rpc.mock.calls[0]).toEqual(["saldo_quote_bill_v1", { p_restaurant: RESTAURANT, p_account: "account", p_digest: "d".repeat(64),
      p_user: "user-1", p_actor: "w@example.test", p_table: TABLE, p_orders: [ORDER], p_tip_cents: 1000, p_ceiling_cents: 6000,
      p_client_key: bill.key }]);
    expect(JSON.stringify(m.rpc.mock.calls)).not.toContain(CODE);
  });

  it("checks the role and the limiter before it looks at the card", async () => {
    m.member.mockResolvedValue(null);
    expect((await quote(post("/api/saldo/quote", bill))).status).toBe(403);
    m.member.mockResolvedValue({ restaurantId: RESTAURANT, role: "waiter", email: "w", userId: "u" });
    expect((await quote(post("/api/saldo/quote", { ...bill, posRef: ORDER }))).status).toBe(403);
    m.limited.mockResolvedValue(true);
    expect((await quote(post("/api/saldo/quote", bill))).status).toBe(429);
    expect(m.limited.mock.calls[0].at(-1)).toBe("refuse");
    expect(m.rows).not.toHaveBeenCalled();
  });

  it("refuses by name: offline, a bad ceiling, an unknown card, a frozen one", async () => {
    const said = async (body: unknown) => { const r = await quote(post("/api/saldo/quote", body)); return [r.status, (await r.json()).refusal]; };
    expect(await said({ ...bill, offline: {} })).toEqual([409, "offline"]);
    expect(await said({ ...bill, maxCents: 1.5 })).toEqual([400, "amount"]);
    m.rpc.mockResolvedValue(refuse("frozen"));
    expect(await said(bill)).toEqual([409, "frozen"]);
    m.rows.mockReturnValue({ data: null, error: null });
    expect(await said(bill)).toEqual([404, "credential"]);
  });

  it("asks again once when the card page in the way is really closed", async () => {
    m.rpc.mockResolvedValue(refuse("paying"));
    m.pages.mockResolvedValue("open");
    expect((await quote(post("/api/saldo/quote", bill))).status).toBe(409);
    expect(m.rpc).toHaveBeenCalledTimes(1);
    m.pages.mockResolvedValue("closed");
    await quote(post("/api/saldo/quote", bill));
    expect(m.rpc).toHaveBeenCalledTimes(3);
  });
});

describe("POST /api/saldo/collect", () => {
  it("binds cash to the open shift, logs one line per tender, and clears the bill", async () => {
    m.rpc.mockResolvedValue({ data: settled, error: null });
    const res = await collect(post("/api/saldo/collect", { quoteId: QUOTE, method: "cash" }));
    expect(res.status).toBe(200);
    expect(m.rpc.mock.calls[0][1]).toMatchObject({ p_method: "cash", p_shift: "shift-1", p_terminal: null });
    expect(m.logged.mock.calls.map(([e]) => e.detail).map((d: string) => /method=(\S+)/.exec(d)?.[1])).toEqual(["saldo", "cash"]);
    expect(m.closed).toHaveBeenCalled();
  });

  it("does not log a replay again", async () => {
    m.rpc.mockResolvedValue({ data: { ...settled, replayed: true }, error: null });
    expect((await collect(post("/api/saldo/collect", { quoteId: QUOTE, method: "cash" }))).status).toBe(200);
    expect(m.logged).not.toHaveBeenCalled();
  });

  it("refuses an online card for the rest, an offline collection and a stale quote", async () => {
    const said = async (body: unknown) => { const r = await collect(post("/api/saldo/collect", body)); return [r.status, (await r.json()).refusal]; };
    expect(await said({ quoteId: QUOTE, method: "online" })).toEqual([409, "online_mixed"]);
    expect(await said({ quoteId: QUOTE, offline: {} })).toEqual([409, "offline"]);
    expect(m.rpc).not.toHaveBeenCalled();
    m.rpc.mockResolvedValue(refuse("quote_stale"));
    expect(await said({ quoteId: QUOTE })).toEqual([409, "quote_stale"]);
  });

  it("cancels a quote with the login that asks", async () => {
    m.rpc.mockResolvedValue({ data: { quote_id: QUOTE, status: "cancelled" }, error: null });
    expect((await cancel(post("/api/saldo/cancel", { quoteId: QUOTE }))).status).toBe(200);
    expect(m.rpc).toHaveBeenCalledWith("saldo_cancel_quote_v1", { p_restaurant: RESTAURANT, p_quote: QUOTE, p_user: "user-1" });
  });
});

describe("POST /api/saldo/pay", () => {
  const body = { restaurantId: RESTAURANT, tableId: TABLE, sessionId: "s", orderIds: [ORDER], code: CODE, maxCents: 10000, key: "key-123456789" };
  const said = async () => { const r = await pay(post("/api/saldo/pay", body)); return [r.status, (await r.json()).refusal]; };

  it("pays the diner's own orders and answers what is left", async () => {
    m.rpc.mockResolvedValue({ data: { ...settled, rest_cents: 0, remaining_cents: 700 }, error: null });
    const res = await pay(post("/api/saldo/pay", body));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, remainingCents: 700 });
    expect(res.headers.get("cache-control")).toContain("no-store");
    expect(m.rpc.mock.calls[0][1]).toMatchObject({ p_orders: [ORDER], p_ceiling_cents: 10000, p_digest: "d".repeat(64) });
  });

  it("fails closed before the code is read", async () => {
    m.room.mockResolvedValue(true);
    expect((await pay(post("/api/saldo/pay", body))).status).toBe(429);
    expect(m.room.mock.calls[0].at(-1)).toBe("refuse");
    expect(m.rows).not.toHaveBeenCalled();
  });

  it("refuses somebody not at the table, a waiter's bill, a divided one and another's order", async () => {
    m.access.mockResolvedValueOnce(null);
    expect((await said())[0]).toBe(403);
    m.waiter.mockResolvedValueOnce(true);
    expect((await said())[0]).toBe(409);
    m.dividing.mockResolvedValueOnce(true);
    expect(await said()).toEqual([409, "split"]);
    m.bill.mockResolvedValueOnce([{ id: ORDER, paid: true }]);
    expect(await said()).toEqual([409, "order"]);
    m.waiter.mockRejectedValueOnce(new Error("down"));
    expect((await said())[0]).toBe(503);
    expect(m.rpc).not.toHaveBeenCalled();
  });

  it("answers a retry of a payment already made without asking the closed table", async () => {
    m.rows.mockImplementation((table: string) => ({ error: null, data: { id: table } }));
    m.access.mockResolvedValue(null);
    m.rpc.mockResolvedValue({ data: { ...settled, replayed: true }, error: null });
    expect((await said())[0]).toBe(200);
    expect(m.access).not.toHaveBeenCalled();
  });
});
