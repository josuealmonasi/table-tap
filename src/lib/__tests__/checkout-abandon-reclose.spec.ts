import { beforeEach, expect, it, vi } from "vitest";
import type Stripe from "stripe";

const close = vi.hoisted(() => vi.fn(async () => {}));
const rpc = vi.hoisted(() => vi.fn<(name: string, args: object) => Promise<{
  data: string | null; error: { message: string } | null;
}>>());
vi.mock("@/lib/table-session", () => ({ closeSessionIfClear: close }));
vi.mock("@/lib/diner-attempt", () => ({ finishDinerCheckout: async () => {} }));
vi.mock("@/lib/diner-checkout", () => ({ verifyDinerCheckout: async () => {} }));
vi.mock("@/lib/platform-fee", () => ({ releaseSessionFee: async () => {} }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ rpc }) }));
const { abandonCheckout } = await import("@/lib/checkout-abandon");
const context = { account: "acct_1", livemode: false };
const cart = { id: "checkout-a", status: "expired", payment_status: "unpaid",
  metadata: { order_id: "pending-order" } } as unknown as Stripe.Checkout.Session;

beforeEach(() => {
  close.mockClear();
  rpc.mockReset().mockResolvedValue({ data: null, error: null });
});

it("cleans up the sitting's split after the atomic expiry closes it", async () => {
  rpc.mockResolvedValue({ data: "s1", error: null });
  await abandonCheckout(cart, context);
  expect(rpc).toHaveBeenCalledExactlyOnceWith("abandon_pay_now_order_v1", {
    p_order: "pending-order", p_session: "checkout-a", p_attempt: null,
  });
  expect(close).toHaveBeenCalledWith("s1", "paid");
  expect(rpc.mock.invocationCallOrder[0]).toBeLessThan(close.mock.invocationCallOrder[0]);
});

it("leaves a sitting with nothing paid open when there is still a party", async () => {
  await abandonCheckout(cart, context);
  expect(close).not.toHaveBeenCalled();
});

it("does not clean up the sitting when the expiry transaction failed", async () => {
  rpc.mockResolvedValue({ data: null, error: { message: "boom" } });
  await expect(abandonCheckout(cart, context)).rejects.toThrow("boom");
  expect(close).not.toHaveBeenCalled();
});

it("never abandons a completed no-cost order", async () => {
  await expect(abandonCheckout({ ...cart, status: "complete", payment_status: "no_payment_required" }, context))
    .rejects.toThrow("has not expired unpaid");
  expect(rpc).not.toHaveBeenCalled();
});

it("closes a sitting that only an abandoned provisional checkout opened, so the next party starts clean", async () => {
  const { readFileSync } = await import("node:fs");
  const schema = readFileSync("supabase/schema.sql", "utf8");
  const body = schema.split("create or replace function public.abandon_pay_now_order_v1(")[1]?.split("$$;")[0] ?? "";
  const cleanup = body.indexOf("perform public.abandon_checkout(");
  expect(cleanup).toBeGreaterThan(0);
  const after = body.slice(cleanup);
  expect(after).toMatch(/not exists \(select 1 from orders where session_id = v_sitting\)\s+and exists \(select 1 from table_session_members where session_id = v_sitting and auto_approved\)/);
  expect(after).toContain("perform public.close_session_if_clear_v3(v_sitting,");
});
