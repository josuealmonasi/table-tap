import { expect, it, vi } from "vitest";

// reviewbills: a waiter's request saved before bills were held to one currency
// offered Approve, and the database answered a generic conflict every time.
vi.mock("@/lib/paged", () => ({ everyRowIn: async (_ids: string[], _q: unknown, what: string) => what === "the discount orders"
  ? [{ id: "a", total: 100, tip: 0, service_fee: 0, paid: false, written_off: false, status: "ready", coupon_code: null, currency: "MXN" },
     { id: "b", total: 100, tip: 0, service_fee: 0, paid: false, written_off: false, status: "ready", coupon_code: null, currency: "USD" }]
  : [] }));
vi.mock("@/lib/plan-server", () => ({ getPlan: async () => null }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
import { readDiscountBlockers } from "@/lib/support-discount-blockers";

it("a saved request over two currencies is blocked with the reason, so only Reject is offered", async () => {
  const blockers = await readDiscountBlockers("r", [{ id: "req", order_ids: ["a", "b"], code: "TWENTY", amount: 20 }]);
  expect(blockers.get("req")).toBe("apiErr.discountTwoCurrencies");
});
