import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  limited: vi.fn(), available: vi.fn(), restaurant: vi.fn(), cardAccount: vi.fn(), open: vi.fn(), openSession: vi.fn(),
  till: vi.fn(), counter: vi.fn(),
}));
vi.mock("@/lib/rate-limit", () => ({ clientKey: () => "ip", isRateLimited: m.limited }));
vi.mock("@/lib/i18n/server", () => ({ getLocale: async () => "en" }));
vi.mock("@/lib/api-guard", () => ({ actingCounter: m.counter }));
vi.mock("@/lib/stripe", () => ({ stripe: {} }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({
  from: () => { const q = { select: () => q, eq: () => q, maybeSingle: m.restaurant }; return q; },
}) }));
vi.mock("@/lib/saldo/ledger", () => ({ saldoAvailable: m.available }));
vi.mock("@/lib/saldo/loads", () => ({ openOnlineLoad: m.open, tillLoad: m.till }));
vi.mock("@/lib/saldo/load-request", async importActual => ({
  ...(await importActual<typeof import("@/lib/saldo/load-request")>()), cardAccount: m.cardAccount,
}));
vi.mock("@/lib/saldo/online-load", async importActual => ({
  ...(await importActual<typeof import("@/lib/saldo/online-load")>()), openOnlineLoadSession: m.openSession,
}));
import { POST as load } from "../load/route";
import { POST as tillLoad } from "../till-load/route";

const RESTAURANT = "22222222-2222-4222-8222-222222222222";
const post = (path: string, body: unknown) => new NextRequest(`https://example.test${path}`, { method: "POST", body: JSON.stringify(body) });
const online = { restaurantId: RESTAURANT, code: "ABCDEFGHJKMN", amountCents: 50000, termsVersion: "saldo-2026-12-borrador", key: "key-123456789" };
const funding = { funding_id: "f1", status: "pending", stripe_account_id: "acct_venue", livemode: false, stripe_params: {}, folio: null };

beforeEach(() => {
  vi.resetAllMocks();
  process.env.STRIPE_SECRET_KEY = "sk_test_saldo";
  m.limited.mockResolvedValue(false);
  m.available.mockResolvedValue(true);
  m.restaurant.mockResolvedValue({ data: { stripe_account_id: "acct_venue", stripe_charges_enabled: true }, error: null });
  m.cardAccount.mockResolvedValue({ ok: true, accountId: "acc", digest: "d".repeat(64) });
  m.counter.mockResolvedValue({ restaurantId: RESTAURANT, role: "cashier", email: "c@example.test", userId: "cashier-1" });
});

describe("POST /api/saldo/load", () => {
  it("reserves first, then answers the bound Checkout page", async () => {
    m.open.mockResolvedValue({ ok: true, data: funding });
    m.openSession.mockResolvedValue({ id: "cs_test_1", status: "open", url: "https://checkout.stripe.test/c" });
    const res = await load(post("/api/saldo/load", online));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ fundingId: "f1", status: "pending", url: "https://checkout.stripe.test/c" });
    const [, restaurant, attempt, key] = m.open.mock.calls[0];
    expect([restaurant, attempt.amountCents, attempt.accountId, attempt.livemode, key]).toEqual([RESTAURANT, 50000, "acc", false, online.key]);
    expect(attempt.stripeParams.metadata).toEqual({ saldo_funding: attempt.fundingId, restaurant_id: RESTAURANT });
    expect(attempt.stripeParams.payment_intent_data.application_fee_amount).toBeUndefined();
    expect(JSON.stringify(attempt.stripeParams)).not.toContain(online.code);
    expect(res.headers.get("cache-control")).toContain("no-store");
  });

  it("fails closed when the limiter cannot answer, before reading the code", async () => {
    m.limited.mockResolvedValue(true);
    expect((await load(post("/api/saldo/load", online))).status).toBe(429);
    expect(m.limited).toHaveBeenCalledWith("saldo-load:ip", 10, 60, "refuse");
    expect(m.cardAccount).not.toHaveBeenCalled();
  });

  it("refuses a restaurant with saldo off, or one that cannot take cards, before any Stripe call", async () => {
    m.available.mockResolvedValue(false);
    const off = await load(post("/api/saldo/load", online));
    expect([off.status, (await off.json()).refusal]).toEqual([409, "unavailable"]);
    m.available.mockResolvedValue(true);
    m.restaurant.mockResolvedValue({ data: { stripe_account_id: null, stripe_charges_enabled: false }, error: null });
    const noCards = await load(post("/api/saldo/load", online));
    expect([noCards.status, (await noCards.json()).refusal]).toEqual([409, "stripe_account"]);
    expect(m.open).not.toHaveBeenCalled();
  });

  it("names the cap that refused the top-up", async () => {
    m.open.mockResolvedValue({ ok: false, refusal: "cap_balance" });
    const res = await load(post("/api/saldo/load", online));
    expect([res.status, (await res.json()).refusal]).toEqual([409, "cap_balance"]);
    expect(m.openSession).not.toHaveBeenCalled();
  });

  it("refuses a bad amount and an unknown card", async () => {
    expect((await load(post("/api/saldo/load", { ...online, amountCents: 12.5 }))).status).toBe(400);
    m.cardAccount.mockResolvedValue({ ok: false, refusal: "credential" });
    expect((await load(post("/api/saldo/load", online))).status).toBe(404);
  });
});

describe("POST /api/saldo/till-load", () => {
  const cash = { code: "ABCDEFGHJKMN", amountCents: 20000, rail: "cash", termsVersion: "saldo-2026-12-borrador", key: "key-123456789" };

  it("loads cash as the signed-in cashier and answers the receipt folio", async () => {
    m.till.mockResolvedValue({ ok: true, data: { funding_id: "f2", status: "credited", rail: "cash", amount_cents: 20000, folio: 7, replayed: false } });
    const res = await tillLoad(post("/api/saldo/till-load", cash));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ fundingId: "f2", folio: 7, status: "credited" });
    expect(m.till.mock.calls[0][2]).toEqual({ accountId: "acc", digest: "d".repeat(64), amountCents: 20000, rail: "cash",
      cashierId: "cashier-1", terminalRef: null });
  });

  it("is only for owners, managers and cashiers", async () => {
    m.counter.mockResolvedValue(null);
    expect((await tillLoad(post("/api/saldo/till-load", cash))).status).toBe(403);
    expect(m.till).not.toHaveBeenCalled();
  });

  it.each(["waiter", "kitchen"])("refuses a %s before reading the card: no account, no terms, one answer", async role => {
    m.counter.mockResolvedValue({ restaurantId: RESTAURANT, role, email: "s@example.test", userId: "staff-1" });
    const valid = await tillLoad(post("/api/saldo/till-load", cash));
    const invalid = await tillLoad(post("/api/saldo/till-load", { ...cash, code: "not-a-card" }));
    expect([valid.status, invalid.status]).toEqual([403, 403]);
    expect(await valid.json()).toEqual(await invalid.json());
    expect(m.cardAccount).not.toHaveBeenCalled();
    expect(m.till).not.toHaveBeenCalled();
  });

  it("refuses the offline path: saldo writes need a connection", async () => {
    const res = await tillLoad(post("/api/saldo/till-load", { ...cash, offline: { queuedAt: 1 } }));
    expect([res.status, (await res.json()).refusal]).toEqual([409, "offline"]);
    expect(m.cardAccount).not.toHaveBeenCalled();
  });

  it("sends a terminal load's voucher reference and names a reused one", async () => {
    m.till.mockResolvedValue({ ok: false, refusal: "terminal_ref_used" });
    const res = await tillLoad(post("/api/saldo/till-load", { ...cash, rail: "terminal", terminalRef: "VOUCHER-1" }));
    expect([res.status, (await res.json()).refusal]).toEqual([409, "terminal_ref_used"]);
    expect(m.till.mock.calls[0][2].terminalRef).toBe("VOUCHER-1");
  });

  it("names a cash load with no open shift", async () => {
    m.till.mockResolvedValue({ ok: false, refusal: "shift" });
    const res = await tillLoad(post("/api/saldo/till-load", cash));
    expect([res.status, (await res.json()).refusal]).toEqual([409, "shift"]);
  });

  it("fails closed on the limiter", async () => {
    m.limited.mockResolvedValue(true);
    expect((await tillLoad(post("/api/saldo/till-load", cash))).status).toBe(429);
    expect(m.limited).toHaveBeenCalledWith(`saldo-till:${RESTAURANT}:cashier-1`, 30, 60, "refuse");
  });
});
