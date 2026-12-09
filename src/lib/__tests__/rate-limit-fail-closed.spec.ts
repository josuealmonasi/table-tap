import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";

// The limiter's backend, made to fail on demand.
let failure: "error" | "throw" | null = null;
let count: unknown = 1;
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    rpc: async () => {
      if (failure === "throw") throw new Error("network down");
      if (failure === "error") return { data: null, error: { message: "statement timeout" } };
      return { data: count, error: null };
    },
  }),
}));

const { isCouponGuessLimited, isRateLimited, isTableLimited } = await import("@/lib/rate-limit");
const req = new NextRequest("https://tabletap.shop");

describe("a limiter that cannot count", () => {
  beforeEach(() => { failure = null; count = 1; });

  it.each([0, 1, 5, 6])("accepts the count %s and applies the quota", async value => {
    count = value;
    expect(await isRateLimited("x", 5, 60)).toBe(value > 5);
    expect(await isRateLimited("x", 5, 60, "refuse")).toBe(value > 5);
  });

  it.each([null, "1", {}, NaN, Infinity, -Infinity, -1, 1.5])("uses the error policy for the invalid count %s", async value => {
    count = value;
    expect(await isRateLimited("x", 5, 60)).toBe(false);
    expect(await isRateLimited("x", 5, 60, "refuse")).toBe(true);
  });

  for (const kind of ["error", "throw"] as const) {
    it(`lets a polled read through on a backend ${kind}`, async () => {
      failure = kind;
      expect(await isRateLimited("x", 5, 60)).toBe(false);
    });

    it(`refuses a guessable code or a mail send on a backend ${kind}`, async () => {
      failure = kind;
      expect(await isRateLimited("x", 5, 60, "refuse")).toBe(true);
    });
  }

  it("uses the chosen policy for a table counter error", async () => {
    failure = "error";
    expect(await isTableLimited(req, "receipt", null, 5)).toBe(false);
    expect(await isTableLimited(req, "receipt", null, 5, 60, "refuse")).toBe(true);
  });

  it("refuses coupon guesses when the shared counter fails or exceeds ten hits", async () => {
    count = 10;
    expect(await isCouponGuessLimited(req)).toBe(false);
    count = 11;
    expect(await isCouponGuessLimited(req)).toBe(true);
    failure = "error";
    expect(await isCouponGuessLimited(req)).toBe(true);
  });
});

describe("guessing and mail routes fail closed", () => {
  it.each([
    "src/app/api/password-reset/route.ts",
    "src/app/api/password-reset/confirm/route.ts",
    "src/app/api/signup/route.ts",
    "src/app/api/signup/confirm/route.ts",
    "src/app/api/signup/resend/route.ts",
    "src/app/api/orders/by-payment/route.ts",
    "src/app/api/receipt/route.ts",
    "src/app/api/account/email/route.ts",
    "src/app/api/loyalty/card/route.ts",
    "src/app/api/loyalty/card-email/route.ts",
    "src/app/api/digest/confirm/route.ts",
    "src/app/api/tickets/confirm/route.ts",
    "src/app/api/stock-email/route.ts",
    "src/app/api/stock-email/confirm/route.ts",
    "src/app/api/settings/digest-recipients/route.ts",
    "src/app/api/table-membership/route.ts",
  ])("%s fails closed", file => {
    expect(readFileSync(file, "utf8")).toMatch(/"refuse"[);]|"refuse" : "allow"\)/);
  });

  it.each([
    ["src/app/api/coupons/validate/route.ts", "await findCoupon("],
    ["src/app/api/checkout/route.ts", "await claimCheckoutCoupon("],
    ["src/app/api/bill/pay/route.ts", "await findCoupon("],
  ])("%s uses the shared limiter before looking up a coupon", (file, lookup) => {
    const source = readFileSync(file, "utf8");
    const limiter = source.indexOf("await isCouponGuessLimited(req)");
    expect(limiter).toBeGreaterThan(-1);
    expect(source.indexOf(lookup)).toBeGreaterThan(limiter);
  });
});
