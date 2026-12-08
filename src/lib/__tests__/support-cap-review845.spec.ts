import { describe, expect, it, vi } from "vitest";
import type Stripe from "stripe";
import { refundDue } from "@/lib/refund-due";
import { guardRefundSend, type DueAttempt } from "@/lib/refunds/due-send-guard";
import { read } from "./invariants/helpers";

vi.mock("@/lib/activity-log", () => ({ logEvent: vi.fn() }));
vi.mock("@/lib/stripe", () => ({ stripe: {} }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));

function dueDb(row: Record<string, unknown>) {
  const rpc = vi.fn();
  const chain = { select: () => chain, eq: () => chain, maybeSingle: async () => ({ data: row, error: null }) };
  return { db: { from: () => chain, rpc } as never, rpc };
}

describe("review845: Support's limit holds on every path", () => {
  it("fee recovery never refunds a customer when the due reopened (finding 1)", async () => {
    const { db, rpc } = dueDb({ id: "d1", amount: 2000, currency: "mxn", refunded_at: null, fee_reconciled_at: null,
      stripe_payment_intent: "pi_1", stripe_account_id: "acct_1" });
    const answer = await refundDue(db, "r1", "d1", "fee recovery", {} as Stripe, undefined, true);
    expect(answer).toMatchObject({ ok: false, status: 409 });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("a replacement after a refund made by hand is checked against the actor's limit now (finding 2)", async () => {
    const rpc = vi.fn(async () => ({ data: { outcome: "over_limit" }, error: null }));
    const client = {
      refunds: { list: () => (async function* () { yield { id: "re_hand", amount: 10000, status: "succeeded", metadata: {} }; })() },
      paymentIntents: { retrieve: async () => ({ latest_charge: { amount: 100000, amount_refunded: 10000 } }) },
    } as unknown as Stripe;
    const attempt = { id: "a1", attempt_no: 1, amount: 900, idempotency_key: "k", stripe_account_id: "acct_1",
      stripe_payment_intent: "pi_1", charge_refund_ids: [] } as DueAttempt;
    const guard = await guardRefundSend({ rpc } as never, client,
      { restaurantId: "r1", dueId: "d1", actor: "s@x", actorUser: "u-support", intent: "pi_1", attempt });
    expect(guard).toEqual({ kind: "over_limit" });
    expect(rpc).toHaveBeenCalledWith("reconcile_refund_due_send_support_v1", expect.objectContaining({ p_actor_user: "u-support" }));
  });

  it("every decision passes the actor's user id, whatever role was read at entry (finding 3)", () => {
    expect(read("src/app/api/refunds-due/route.ts")).toMatch(/refundDue\(db, actor\.restaurantId, body\.id, actor\.email, undefined, actor\.userId\)/);
    expect(read("src/app/api/order-refunds/route.ts")).toMatch(/supportUser: actor\.userId \}/);
    expect(read("src/app/api/bill/discount/approve/route.ts")).toMatch(/checkoutPageRpc\("approve_discount_request_support_v1"[\s\S]{0,200}p_actor_user: actor\.userId/);
    expect(read("src/lib/refunds/due-list.ts")).toMatch(/refundDue\(db, restaurantId, row\.id, "fee recovery", client, undefined, true\)/);
  });
});

describe("review845b: the side paths", () => {
  it("cancelling an order refunds through the capped writer, with the actor's id (finding 1)", () => {
    expect(read("src/app/api/orders/cancel/route.ts")).toMatch(/executeOrderRefund\(actor\.restaurantId, op\.id, actor\.email, undefined, \{ supportUser: actor\.userId \}\)/);
  });
  it("the order-fee worker never prepares a customer refund (finding 4)", () => {
    const ops = read("src/lib/refunds/operations.ts");
    expect(ops).toMatch(/executeOrderRefund\(restaurantId, operation\.id, actor, stripe, \{ feeOnly: true, allowReview: false \}\)/);
    expect(ops.indexOf("if (feeOnly) return false;")).toBeLessThan(ops.indexOf("discoverReturn(client"));
  });
  it("an owner approves on a two-currency sitting; only Support needs one currency (finding 2)", () => {
    expect(read("supabase/schema.sql")).toContain("case when v_currencies = 1 then v_currency end) then");
  });
  it("a replacement the actor may no longer decide is undone; recording coverage is not (finding 6)", () => {
    expect(read("supabase/schema.sql")).toMatch(/v->>'outcome' = 'retry' and not public\.support_may_decide_v1/);
  });
});
