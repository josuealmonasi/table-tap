import type Stripe from "stripe";
import { beforeEach, expect, it, vi } from "vitest";
import type { SaldoDb } from "../call";
import { recordRefundEvent, saldoRefundAttemptId, sendRefundAttempt } from "../refund-attempt";

vi.mock("@/lib/diner-checkout", () => ({ stripeLiveMode: () => false }));

const ID = "11111111-1111-4111-8111-111111111111";
const attempt = { id: ID, restaurant_id: "r", funding_id: "f", amount_cents: 5000, status: "pending", stripe_account_id: "acct_venue",
  livemode: false, stripe_payment_intent: "pi_1", stripe_refund_id: null as string | null, idempotency_key: `saldo-refund-attempt-${ID}` };
const refund = { id: "re_test_1", status: "succeeded", amount: 5000, currency: "mxn", payment_intent: "pi_1",
  metadata: { saldo_refund_attempt: ID } };
const on = { stripeAccount: "acct_venue" };

function database(row: typeof attempt | null, answer: unknown = { data: { status: "succeeded" }, error: null }) {
  const rpc = vi.fn(() => Promise.resolve(answer));
  const q = { select: () => q, eq: () => q, maybeSingle: () => Promise.resolve({ data: row, error: null }) };
  return { db: { from: () => q, rpc } as unknown as SaldoDb, rpc };
}
const create = vi.fn(), list = vi.fn(), retrieve = vi.fn();
const client = { refunds: { create, list, retrieve } } as unknown as Stripe;

beforeEach(() => {
  vi.clearAllMocks();
  list.mockResolvedValue({ data: [], has_more: false });
  create.mockResolvedValue(refund);
  retrieve.mockResolvedValue(refund);
});

it("refunds the saved charge on the saved account, under the attempt's own key, and records the answer", async () => {
  const { db, rpc } = database(attempt);
  expect(await sendRefundAttempt(db, client, "r", ID)).toBe(true);
  expect(create).toHaveBeenCalledWith({ payment_intent: "pi_1", amount: 5000, metadata: { saldo_refund_attempt: ID, saldo_funding: "f" } },
    { ...on, idempotencyKey: attempt.idempotency_key });
  expect(rpc).toHaveBeenCalledWith("saldo_record_attempt_v1", { p_restaurant: "r", p_attempt: ID, p_refund_id: "re_test_1",
    p_refund_status: "succeeded", p_stripe_account: "acct_venue", p_livemode: false, p_payment_intent: "pi_1", p_currency: "mxn", p_amount_cents: 5000 });
});

it("finds the refund an earlier call made instead of making another", async () => {
  list.mockResolvedValue({ data: [{ ...refund, id: "re_other", metadata: {} }, refund], has_more: false });
  await sendRefundAttempt(database(attempt).db, client, "r", ID);
  expect(create).not.toHaveBeenCalled();
});

it("sends nothing when it cannot see every refund on the charge", async () => {
  list.mockResolvedValue({ data: [{ ...refund, metadata: {} }], has_more: true });
  await expect(sendRefundAttempt(database(attempt).db, client, "r", ID)).rejects.toThrow("Too many refunds");
  expect(create).not.toHaveBeenCalled();
});

it("reads a refund it already knows again, and sends nothing for a settled attempt or another mode", async () => {
  await sendRefundAttempt(database({ ...attempt, stripe_refund_id: "re_test_1" }).db, client, "r", ID);
  expect(retrieve).toHaveBeenCalledWith("re_test_1", on);
  expect(await sendRefundAttempt(database({ ...attempt, status: "failed" }).db, client, "r", ID)).toBe(false);
  await expect(sendRefundAttempt(database({ ...attempt, livemode: true }).db, client, "r", ID)).rejects.toThrow("other Stripe mode");
  await expect(sendRefundAttempt(database(null).db, client, "r", ID)).rejects.toThrow("missing");
  expect(create).not.toHaveBeenCalled();
  expect(list).not.toHaveBeenCalled();
});

it("says the outcome is unknown when Stripe's answer could not be recorded", async () => {
  const { db } = database(attempt, { data: null, error: { message: "saldo_refused:refund_mismatch" } });
  await expect(sendRefundAttempt(db, client, "r", ID)).rejects.toThrow("refund_mismatch");
});

it("matches an event by our own attempt id only", () => {
  expect(saldoRefundAttemptId({ metadata: { saldo_refund_attempt: ID } })).toBe(ID);
  expect(saldoRefundAttemptId({ metadata: { saldo_refund_attempt: "nope" } })).toBeNull();
  expect(saldoRefundAttemptId({ metadata: {} })).toBeNull();
});

it("leaves an event that does not match alone, and has Stripe repeat one it could not record", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const event = refund as unknown as Stripe.Refund;
  await recordRefundEvent(database(null).db, event, "acct_venue", false);
  await recordRefundEvent(database(attempt, { data: null, error: { message: "saldo_refused:refund_mismatch" } }).db, event, "acct_venue", false);
  expect(warn).toHaveBeenCalledTimes(2);
  await expect(recordRefundEvent(database(attempt, { data: null, error: { message: "connection lost" } }).db, event, "acct_venue", false))
    .rejects.toThrow("Could not record");
  warn.mockRestore();
});
