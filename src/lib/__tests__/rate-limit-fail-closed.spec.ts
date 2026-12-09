import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";

// The limiter's backend, made to fail on demand.
let failure: "error" | "throw" | null = null;
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    rpc: async () => {
      if (failure === "throw") throw new Error("network down");
      if (failure === "error") return { data: null, error: { message: "statement timeout" } };
      return { data: 1, error: null };
    },
  }),
}));

const { isRateLimited } = await import("@/lib/rate-limit");

describe("a limiter that cannot count", () => {
  beforeEach(() => { failure = null; });

  it("still counts normally when the backend answers", async () => {
    expect(await isRateLimited("x", 5, 60)).toBe(false);
    expect(await isRateLimited("x", 5, 60, "refuse")).toBe(false);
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

  // Each of these limits is all that stands between a caller and guessing a
  // code or sending mail. Dropping the flag reopens the door silently.
  it.each([
    "src/app/api/coupons/validate/route.ts",
    "src/app/api/password-reset/route.ts",
    "src/app/api/password-reset/confirm/route.ts",
    "src/app/api/signup/route.ts",
    "src/app/api/signup/confirm/route.ts",
    "src/app/api/signup/resend/route.ts",
    "src/app/api/orders/by-payment/route.ts",
    "src/app/api/account/email/route.ts",
    "src/app/api/loyalty/card-email/route.ts",
    "src/app/api/digest/confirm/route.ts",
    "src/app/api/tickets/confirm/route.ts",
    "src/app/api/stock-email/route.ts",
    "src/app/api/stock-email/confirm/route.ts",
    "src/app/api/settings/digest-recipients/route.ts",
    "src/app/api/table-membership/route.ts",
  ])("%s fails closed", file => {
    expect(readFileSync(file, "utf8")).toMatch(/"refuse"\)|"refuse" : "allow"\)/);
  });
});
