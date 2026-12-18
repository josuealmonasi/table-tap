import type Stripe from "stripe";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { RecoveryEvidenceError } from "@/lib/recovery/evidence-error";
import type { SaldoDb } from "../call";
import { expireSaldoSession, isSaldoSession, settleSaldoSession } from "../settle-load";

const FUNDING = "11111111-1111-4111-8111-111111111111";
const RESTAURANT = "22222222-2222-4222-8222-222222222222";
const OBLIGATION = "33333333-3333-4333-8333-333333333333";

function session(over: Partial<Stripe.Checkout.Session> = {}): Stripe.Checkout.Session {
  return { id: "cs_test_abc", livemode: false, status: "complete", payment_status: "paid", currency: "mxn",
    amount_total: 50000, payment_intent: "pi_test_abc", metadata: { saldo_funding: FUNDING, restaurant_id: RESTAURANT },
    ...over } as Stripe.Checkout.Session;
}

const context = { account: "acct_venue", livemode: false };

function fakes(answers: Record<string, unknown>) {
  const rpc = vi.fn(async (fn: string) => ({ data: answers[fn] ?? null, error: answers[`${fn}:error`] ?? null }));
  const obligation = { id: OBLIGATION, funding_id: FUNDING, amount_cents: 50000, status: "due", stripe_account_id: "acct_venue",
    stripe_payment_intent: "pi_test_abc", stripe_refund_id: null, idempotency_key: `saldo-refund-${FUNDING}` };
  const query = { select: () => query, eq: () => query, maybeSingle: async () => ({ data: obligation, error: null }) };
  const db = { rpc, from: () => query } as unknown as SaldoDb;
  const refunds = { create: vi.fn(async () => ({ id: "re_test_1", status: "succeeded", amount: 50000 })), retrieve: vi.fn() };
  const client = { refunds } as unknown as Stripe;
  return { db, rpc, client, refunds };
}

beforeEach(() => { process.env.STRIPE_SECRET_KEY = "sk_test_saldo"; });

describe("settleSaldoSession", () => {
  it("knows a top-up from an order", () => {
    expect(isSaldoSession(session())).toBe(true);
    expect(isSaldoSession(session({ metadata: { order_id: "o1" } }))).toBe(false);
  });

  it("credits a paid session with every fact Stripe reported", async () => {
    const { db, rpc, client, refunds } = fakes({ saldo_credit_online_load_v1: { status: "credited", folio: 1 } });
    await settleSaldoSession(session(), context, client, db);
    expect(rpc).toHaveBeenCalledWith("saldo_credit_online_load_v1", { p_restaurant: RESTAURANT, p_funding: FUNDING,
      p_session: "cs_test_abc", p_stripe_account: "acct_venue", p_livemode: false, p_currency: "mxn",
      p_amount_cents: 50000, p_payment_intent: "pi_test_abc" });
    expect(refunds.create).not.toHaveBeenCalled();
  });

  it("a duplicate delivery the database answers as replayed sends nothing", async () => {
    const { db, client, refunds } = fakes({ saldo_credit_online_load_v1: { status: "credited", replayed: true } });
    await settleSaldoSession(session(), context, client, db);
    expect(refunds.create).not.toHaveBeenCalled();
  });

  it("never believes an event from another mode or with no account", async () => {
    const { db, rpc, client } = fakes({});
    await expect(settleSaldoSession(session(), { livemode: false }, client, db)).rejects.toBeInstanceOf(RecoveryEvidenceError);
    await expect(settleSaldoSession(session({ livemode: true }), context, client, db)).rejects.toBeInstanceOf(RecoveryEvidenceError);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("leaves an unpaid session alone", async () => {
    const { db, rpc, client } = fakes({});
    await settleSaldoSession(session({ payment_status: "unpaid" }), context, client, db);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("treats facts that do not match the attempt as evidence, not as a crash", async () => {
    const { db, client } = fakes({ "saldo_credit_online_load_v1:error": { message: "saldo_refused:funding_mismatch" } });
    await expect(settleSaldoSession(session(), context, client, db)).rejects.toBeInstanceOf(RecoveryEvidenceError);
  });

  it("sends an uncreditable capture back once, on the same charge and account", async () => {
    const { db, rpc, client, refunds } = fakes({
      saldo_credit_online_load_v1: { status: "refund_due", obligation_id: OBLIGATION },
      saldo_finish_refund_obligation_v1: { status: "refunded" },
    });
    await settleSaldoSession(session(), context, client, db);
    expect(refunds.create).toHaveBeenCalledWith(
      { payment_intent: "pi_test_abc", amount: 50000, metadata: { saldo_refund_obligation: OBLIGATION, saldo_funding: FUNDING } },
      { stripeAccount: "acct_venue", idempotencyKey: `saldo-refund-${FUNDING}` });
    expect(rpc).toHaveBeenCalledWith("saldo_finish_refund_obligation_v1", { p_restaurant: RESTAURANT,
      p_obligation: OBLIGATION, p_refund_id: "re_test_1", p_refund_status: "succeeded", p_amount_cents: 50000 });
  });

  it("keeps the obligation for recovery when the refund cannot be sent now", async () => {
    const { db, client, refunds } = fakes({ saldo_credit_online_load_v1: { status: "refund_due", obligation_id: OBLIGATION } });
    refunds.create.mockRejectedValueOnce(new Error("stripe down"));
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(settleSaldoSession(session(), context, client, db)).resolves.toBeUndefined();
    quiet.mockRestore();
  });
});

describe("expireSaldoSession", () => {
  it("cancels the attempt's reservation for its own session", async () => {
    const { db, rpc } = fakes({ saldo_expire_online_load_v1: { status: "cancelled" } });
    await expireSaldoSession(session({ status: "expired", payment_status: "unpaid" }), context, db);
    expect(rpc).toHaveBeenCalledWith("saldo_expire_online_load_v1", { p_restaurant: RESTAURANT, p_funding: FUNDING,
      p_session: "cs_test_abc", p_stripe_account: "acct_venue", p_livemode: false, p_reason: "checkout.session.expired" });
  });
});
