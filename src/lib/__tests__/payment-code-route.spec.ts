import { beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { Role } from "@/lib/membership";
import { paymentCodeRange } from "@/lib/order-code";

const state = vi.hoisted(() => ({
  role: "cashier" as Role,
  lookup: vi.fn(),
  limited: vi.fn(),
}));
vi.mock("@/lib/membership", () => ({ getMember: async () => ({
  user: { id: "staff-id", email: "cashier@example.com" },
  membership: { role: state.role, restaurant: { id: "restaurant" } },
}) }));
vi.mock("@/lib/i18n/server", () => ({ getLocale: async () => "en" }));
vi.mock("@/lib/rate-limit", () => ({ isRateLimited: state.limited }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/payment-code-orders", () => ({ ordersForPaymentCode: state.lookup }));

import { GET } from "@/app/api/orders/by-payment/route";

const get = (code: string) => GET(new NextRequest(`http://localhost/api/orders/by-payment?code=${code}`));

beforeEach(() => {
  state.role = "cashier";
  state.lookup.mockReset().mockResolvedValue(["order"]);
  state.limited.mockReset().mockResolvedValue(false);
});

it("refuses kitchen staff before querying payment-linked orders", async () => {
  state.role = "kitchen";
  expect((await get("PAY-1A2B3C4D")).status).toBe(403);
  expect(state.lookup).not.toHaveBeenCalled();
});

it.each(["PAY-1A2B", "PAY-1A2B3"])("refuses short payment prefixes (%s)", async code => {
  expect((await get(code)).status).toBe(400);
  expect(state.lookup).not.toHaveBeenCalled();
});

it.each(["owner", "manager", "waiter", "cashier"] as const)("allows %s to search by six hex digits", async role => {
  state.role = role;
  const res = await get("PAY-1A2B3C");
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ orderIds: ["order"] });
  expect(state.lookup).toHaveBeenCalledWith({}, "restaurant", {
    from: "1a2b3c00-0000-0000-0000-000000000000",
    to: "1a2b3cff-ffff-ffff-ffff-ffffffffffff",
  });
});

it("rate-limits staff searches before reading the ledger", async () => {
  state.limited.mockResolvedValue(true);
  expect((await get("PAY-1A2B3C4D")).status).toBe(429);
  expect(state.limited).toHaveBeenCalledWith("payment-code:restaurant:cashier@example.com", 30, 60, "refuse");
  expect(state.lookup).not.toHaveBeenCalled();
});

it("matches explicit coverage, including a single frozen legacy order, without adding the sitting", async () => {
  const scopes: string[] = [];
  const legacy = { order_id: null, session_id: "s1", allocation_origin: "legacy", stripe_account_id: "acct_mine" };
  const rows: Record<string, unknown[]> = {
    payments: [
      { ...legacy, id: "direct", order_id: "o-direct" },
      { ...legacy, id: "allocated", stripe_payment_intent: "pi_allocated" },
      { ...legacy, id: "old", stripe_payment_intent: "pi_old" },
      { ...legacy, id: "ambiguous", stripe_payment_intent: "pi_ambiguous" },
      { ...legacy, id: "other", stripe_payment_intent: "pi_other" },
    ],
    payment_allocations: [{ payment_id: "allocated", order_id: "o-allocated" }],
    diner_checkouts: [
      { stripe_payment_intent: "pi_allocated", stripe_account_id: "acct_mine", order_ids: ["o-sitting"] },
      { stripe_payment_intent: "pi_old", stripe_account_id: "acct_mine", order_ids: ["o-old"] },
      { stripe_payment_intent: "pi_ambiguous", stripe_account_id: "acct_mine", order_ids: ["o-old", "o-sitting"] },
      { stripe_payment_intent: "pi_other", stripe_account_id: "acct_other", order_ids: ["o-sitting"] },
    ],
    orders: ["o-direct", "o-allocated", "o-old", "o-sitting"].map(id => ({ id })),
  };
  const db = { from: (table: string) => {
    const q = {
      select: () => q, gte: () => q, lte: () => q, order: () => q, limit: () => q,
      in: (col: string, values: string[]) => {
        if (table === "orders" && col === "id") rows.orders = (rows.orders as { id: string }[])
          .filter(order => values.includes(order.id));
        return q;
      },
      eq: (col: string, value: string) => { if (col === "restaurant_id") scopes.push(`${table}:${value}`); return q; },
      then: (done: (r: { data: unknown[]; error: null }) => void) => done({ data: rows[table], error: null }),
    };
    return q;
  } };
  const { ordersForPaymentCode } = await vi.importActual<typeof import("@/lib/payment-code-orders")>("@/lib/payment-code-orders");
  const ids = await ordersForPaymentCode(db as never, "mine", paymentCodeRange("PAY-1A2B3C4D")!);
  expect(ids.sort()).toEqual(["o-allocated", "o-direct", "o-old"]);
  expect(scopes).toEqual(["payments:mine", "payment_allocations:mine", "diner_checkouts:mine", "orders:mine"]);
});
