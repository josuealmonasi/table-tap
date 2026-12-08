import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { en } from "@/lib/i18n/en";
import { es } from "@/lib/i18n/es";

// sweep-bills 5: a table discount sent without a currency read a peso order
// and a dollar order as one bill.
const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("@/lib/api-guard", () => ({ actingFrontOfHouse: async () => ({ restaurantId: "r", email: "manager", role: "manager" }) }));
vi.mock("@/lib/plan-guard", () => ({ planBlocks: async () => null }));
vi.mock("@/lib/api-error", () => ({ apiError: async (error: string, status: number) => Response.json({ error }, { status }) }));
vi.mock("@/lib/activity-log", () => ({ logEvent: vi.fn() }));
vi.mock("@/lib/coupon-service", () => ({
  findCoupon: async () => ({ id: "coupon", code: "TWENTY", kind: "fixed", value: 20 }),
  couponProblem: () => null,
  toAppliedCoupon: (c: unknown) => c,
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ from: () => {
  const rows = [{ id: "a", total: 100, tip: 0, service_fee: 0, currency: "MXN" }, { id: "b", total: 100, tip: 0, service_fee: 0, currency: "USD" }];
  const q = { select: () => q, is: () => q, eq: () => q,
    then: (resolve: (v: unknown) => unknown) => Promise.resolve({ data: rows, error: null }).then(resolve) };
  return q;
} }) }));
vi.mock("@/lib/checkout-page-rpc", () => ({ checkoutPageRpc: rpc }));
import { POST } from "@/app/api/bill/discount/route";
import { mixesCurrencies } from "@/lib/discount-bill";

it("refuses a table discount over orders in two currencies, in both languages, before writing", async () => {
  const res = await POST(new NextRequest("https://test/api/bill/discount", {
    method: "POST", body: JSON.stringify({ tableId: "t", code: "TWENTY" }),
  }));
  expect(res.status).toBe(409);
  const { error } = await res.json();
  expect(error).toBe("apiErr.discountTwoCurrencies");
  for (const language of [en, es]) expect((language.apiErr as Record<string, string>).discountTwoCurrencies).toBeTruthy();
  expect(rpc).not.toHaveBeenCalled();
});

it("one currency is one bill", () => {
  expect(mixesCurrencies([{ currency: "MXN" }, { currency: "MXN" }])).toBe(false);
  expect(mixesCurrencies([{ currency: "MXN" }, { currency: "USD" }])).toBe(true);
});

it("both SQL discount writers refuse orders in two currencies", () => {
  const sql = readFileSync("supabase/schema.sql", "utf8");
  for (const name of ["approve_discount_request_v4(", "apply_bill_discount_v3("]) {
    const fn = sql.split(`create or replace function public.${name}`).at(-1)!.split("$$;")[0]!;
    expect(fn, name).toMatch(/count\(distinct currency\)[\s\S]*> 1 then return 'changed'/);
    expect(fn.indexOf("count(distinct currency)"), name).toBeLessThan(fn.indexOf("redeem_coupon("));
  }
});
