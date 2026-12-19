import { NextRequest, NextResponse } from "next/server";
import { beforeEach, expect, it, vi } from "vitest";

interface Asked { table: string; filters: [string, unknown][] }
const m = vi.hoisted(() => ({ manager: vi.fn(), limited: vi.fn(), tables: {} as Record<string, unknown[]>, failing: "", available: 0, asked: [] as Asked[] }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/api-guard", () => ({ actingManagerWithRestaurant: m.manager }));
vi.mock("@/lib/rate-limit", () => ({ isRateLimited: m.limited }));
vi.mock("@/lib/loyalty/credential", () => ({ codeDigest: (code: string) => `digest of ${code}` }));
vi.mock("@/lib/api-error", () => ({ apiError: async (error: string, status: number) => NextResponse.json({ error }, { status }) }));
// Answers every filter, so a missing one shows up as a row that should not be there.
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({
  rpc: async () => ({ data: { available_cents: m.available }, error: null }),
  from(table: string) {
    const filters: [string, unknown][] = [];
    let rows = [...(m.tables[table] ?? [])] as Record<string, unknown>[];
    const answer = () => { m.asked.push({ table, filters }); return m.failing === table ? { data: null, error: { message: "down" } } : { data: rows, error: null }; };
    const query: Record<string, unknown> = {
      select(columns: string) {
        const alias = /^owner:(\w+)$/.exec(columns)?.[1];
        if (alias) rows = rows.map(row => ({ ...row, owner: row[alias] }));
        return query;
      },
      eq(key: string, value: unknown) { filters.push([key, value]); rows = rows.filter(row => !(key in row) || row[key] === value); return query; },
      neq(key: string, value: unknown) { rows = rows.filter(row => row[key] !== value); return query; },
      in(key: string, values: unknown[]) { rows = rows.filter(row => values.includes(row[key])); return query; },
      order: () => query, returns: () => query,
      limit(size: number) { rows = rows.slice(0, size); return query; },
      range(from: number, to: number) { rows = rows.slice(from, Math.min(to + 1, from + 1000)); return query; },
      maybeSingle: async () => { const { data, error } = answer(); return { data: data?.[0] ?? null, error }; },
      then: (resolve: (value: unknown) => unknown) => Promise.resolve(answer()).then(resolve),
    };
    return query;
  },
}) }));
import { POST } from "../refund/read/route";

const ask = (body: unknown) => POST(new NextRequest("https://local/api/saldo/refund/read", { method: "POST", body: JSON.stringify(body) }));
const topup = (id: string, extra: object = {}) => ({ id, entry_id: `entry-${id}`, account_id: "account", status: "credited", rail: "cash", amount_cents: 10000, credited_at: "2026-12-10T10:00:00Z", ...extra });
const lot = (id: string) => ({ id: `lot-${id}`, entry_id: `entry-${id}`, kind: "paid", amount_cents: 10000 });

beforeEach(() => {
  vi.clearAllMocks();
  m.asked.length = 0; m.failing = ""; m.available = 8500;
  m.manager.mockResolvedValue({ actor: { restaurantId: "venue", role: "manager" }, userId: "manager" });
  m.limited.mockResolvedValue(false);
  m.tables = {
    loyalty_cards: [{ id: "card" }], saldo_accounts: [{ id: "account", status: "frozen" }],
    saldo_fundings: [topup("a"), topup("unpaid", { status: "pending" })], saldo_lots: [lot("a")],
    saldo_lot_draws: [{ lot_id: "lot-a", amount_cents: 2000 }], saldo_lot_returns: [{ lot_id: "lot-a", amount_cents: 500 }],
  };
});

it("gives what is left of each top-up, reading this restaurant only and never sending the code on", async () => {
  m.tables.saldo_refunds = [{ funding_id: "a", amount_cents: 700, status: "succeeded" }];
  const res = await ask({ code: "0123-4567-89AB" });
  expect(res.headers.get("cache-control")).toBe("private, no-store");
  expect((await res.json()).account).toEqual({ frozen: true, availableCents: 8500, moreTopups: false,
    topups: [{ fundingId: "a", createdAt: "2026-12-10T10:00:00Z", rail: "cash", amountCents: 10000, leftCents: 8500, givenBackCents: 700 }] });
  expect(m.asked.every(q => q.filters.some(([key, value]) => key === "restaurant_id" && value === "venue"))).toBe(true);
  expect(m.asked.find(q => q.table === "loyalty_cards")?.filters).toContainEqual(["credential_digest", "digest of 0123456789AB"]);
});

it("counts every use of a top-up, past the thousand rows one request returns", async () => {
  m.tables.saldo_lot_draws = Array.from({ length: 1500 }, () => ({ lot_id: "lot-a", amount_cents: 5 }));
  m.tables.saldo_lot_returns = [];
  expect((await (await ask({ code: "0123456789AB" })).json()).account.topups[0].leftCents).toBe(2500);
});

it("never offers money set aside in a sale under way", async () => {
  m.available = 3000;
  expect((await (await ask({ code: "0123456789AB" })).json()).account.topups[0].leftCents).toBe(3000);
});

it("lets a debt be settled only when the database would: failed, with no attempt Stripe may still pay", async () => {
  const debt = (id: string, status: string) => ({ id, status, amount_cents: 100, created_at: `2026-12-1${id.length}` });
  m.tables.saldo_refunds = [debt("failed", "failed"), debt("sent", "pending"), debt("paid", "succeeded")];
  m.tables.saldo_refund_obligations = [debt("due", "due"), debt("owed", "failed"), debt("raced", "failed")];
  m.tables.saldo_refund_attempts = [{ refund_id: "failed", status: "failed" }, { obligation_id: "raced", status: "pending" }];
  const body = await (await ask({})).json();
  expect(Object.fromEntries(body.debts.map((d: { id: string; canSettle: boolean }) => [d.id, d.canSettle])))
    .toEqual({ failed: true, sent: false, due: false, owed: true, raced: false });
  expect(body).not.toHaveProperty("account");
});

it("says a card has no balance account, and tells it from a read that failed", async () => {
  m.tables.saldo_accounts = [];
  expect((await (await ask({ code: "0123456789AB" })).json()).account).toBeNull();
  expect((await (await ask({ code: "nonsense" })).json()).account).toBeNull();
  for (const table of ["saldo_refunds", "saldo_refund_obligations", "loyalty_cards"]) {
    m.failing = table;
    expect((await ask({ code: "0123456789AB" })).status, table).toBe(500);
  }
});

it("refuses other roles, and checks the limit before reading anything", async () => {
  m.limited.mockResolvedValue(true);
  expect((await ask({ code: "0123456789AB" })).status).toBe(429);
  m.manager.mockResolvedValue(null);
  expect((await ask({})).status).toBe(403);
  expect(m.asked).toEqual([]);
});
