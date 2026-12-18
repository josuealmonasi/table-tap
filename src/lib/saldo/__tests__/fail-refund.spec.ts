import type Stripe from "stripe";
import { beforeEach, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({ fail: vi.fn(), finish: vi.fn(), read: vi.fn() }));
vi.mock("../loads", () => ({ failRefundObligation: m.fail, finishRefundObligation: m.finish }));
import { failSaldoRefund, saldoRefundObligationId } from "../refund-obligation";
import type { SaldoDb } from "../call";

const OBLIGATION = "11111111-1111-4111-8111-111111111111";
const db = { from: () => { const q = { select: () => q, eq: () => q, maybeSingle: m.read }; return q; } } as unknown as SaldoDb;
const refund = (status: string, metadata: Record<string, string> = { saldo_refund_obligation: OBLIGATION }) =>
  ({ id: "re_test_1234", amount: 50000, status, metadata }) as unknown as Stripe.Refund;

beforeEach(() => {
  vi.resetAllMocks();
  m.read.mockResolvedValue({ data: { restaurant_id: "r1" }, error: null });
  m.fail.mockResolvedValue({ ok: true, data: { obligation_id: OBLIGATION, status: "failed", stripe_refund_id: "re_test_1234" } });
});

it("reads the obligation only from a well-formed metadata id", () => {
  expect(saldoRefundObligationId(refund("failed"))).toBe(OBLIGATION);
  expect(saldoRefundObligationId(refund("failed", { saldo_refund_obligation: "x" }))).toBeNull();
  expect(saldoRefundObligationId(refund("failed", {}))).toBeNull();
});

it.each(["failed", "canceled"])("marks the obligation failed on a %s refund, on the event's own account and mode", async status => {
  await failSaldoRefund(db, refund(status), "acct_venue", false);
  expect(m.fail).toHaveBeenCalledWith(db, "r1", OBLIGATION,
    { id: "re_test_1234", amount: 50000, stripeAccount: "acct_venue", livemode: false });
});

it("leaves a refund that did not fail alone", async () => {
  await failSaldoRefund(db, refund("succeeded"), "acct_venue", false);
  await failSaldoRefund(db, refund("pending"), "acct_venue", false);
  expect(m.fail).not.toHaveBeenCalled();
});

it("ignores an obligation another account names, and a refund that does not match", async () => {
  m.read.mockResolvedValueOnce({ data: null, error: null });
  await failSaldoRefund(db, refund("failed"), "acct_other", false);
  expect(m.fail).not.toHaveBeenCalled();
  m.fail.mockResolvedValueOnce({ ok: false, refusal: "refund_mismatch" });
  await expect(failSaldoRefund(db, refund("failed"), "acct_venue", false)).resolves.toBeUndefined();
});

it("throws on a database error so Stripe sends the event again", async () => {
  m.fail.mockResolvedValueOnce({ ok: false, refusal: null, error: "timeout" });
  await expect(failSaldoRefund(db, refund("failed"), "acct_venue", false)).rejects.toThrow("timeout");
});
