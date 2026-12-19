import { beforeEach, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";

/**
 * A pickup's retry scope names no person (a waiter can read it), so a retry
 * that names somebody else is refused against the pickup's private row.
 */

const rows: Record<string, Record<string, unknown> | null> = {};
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (table: string) => {
      const q = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: rows[table] ?? null, error: null }) };
      return q;
    },
  }),
}));
vi.mock("@/lib/api-error", () => ({ apiError: async (error: string, status: number) => NextResponse.json({ error }, { status }) }));
vi.mock("@/lib/checkout/card-session", () => ({
  readCardSession: async () => ({ status: "open", url: "https://stripe.test/cs_1" }),
}));

const { resumePayNowCheckout } = await import("@/lib/checkout/paynow-retry");
const ana: { name: string; email: string | null; phone: string | null } = { name: "Ana", email: "ana@example.com", phone: null };
const retry = (pickup: typeof ana | null) => resumePayNowCheckout({
  restaurantId: "r1", ref: "ref-1", scope: "scope", stripeAccount: "acct_1", pickup,
});

beforeEach(() => {
  rows.orders = { id: "o1", request_scope: "scope", status: "pending_payment", stripe_session_id: "cs_1", session_id: null };
  rows.order_pickup_private = { customer_name: "Ana", email: "ana@example.com", phone: null };
});

it("resumes the same pickup's page", async () => {
  const response = await retry(ana);
  expect(response?.status).toBe(200);
  expect(await response?.json()).toMatchObject({ url: "https://stripe.test/cs_1", orderId: "o1" });
});

it("refuses a retry that names somebody else, or an order with no pickup row", async () => {
  expect((await retry({ ...ana, name: "Beto" }))?.status).toBe(409);
  expect((await retry({ ...ana, email: null }))?.status).toBe(409);
  rows.order_pickup_private = null;
  expect((await retry(ana))?.status).toBe(409);
});
