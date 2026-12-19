import type Stripe from "stripe";
import { beforeEach, expect, it, vi } from "vitest";
import type { SaldoDb } from "../call";
import { readChargeRefunds, readQueuedCharge, recordChargeRefunds } from "../charge-refunds";

vi.mock("@/lib/diner-checkout", () => ({ stripeLiveMode: () => false }));

const ID = "11111111-1111-4111-8111-111111111111";
const queued = { id: "q", restaurant_id: "r", funding_id: "f", stripe_account_id: "acct_venue", livemode: false,
  stripe_payment_intent: "pi_1", generation: 2 };
const byHand = { id: "re_hand", status: "succeeded", amount: 4000, currency: "mxn", payment_intent: "pi_1", metadata: {} };
const list = vi.fn();
const client = { refunds: { list } } as unknown as Stripe;

type Answers = Record<string, { data: unknown; error: { message: string } | null }>;
function database(row: object | null = queued, over: Answers = {}) {
  const answers: Answers = { saldo_queue_charge_read_v1: { data: "q", error: null }, saldo_finish_charge_read_v1: { data: true, error: null },
    saldo_record_dashboard_refund_v1: { data: { outcome: "applied" }, error: null }, ...over };
  const rpc = vi.fn<(name: string, args: unknown) => Promise<Answers[string]>>(async name => answers[name]);
  const q = { select: () => q, eq: () => q, maybeSingle: () => Promise.resolve({ data: row, error: null }) };
  return { db: { from: () => q, rpc } as unknown as SaldoDb, rpc, named: () => rpc.mock.calls.map(([name]) => name) };
}

beforeEach(() => { vi.clearAllMocks(); list.mockResolvedValue({ data: [byHand], has_more: false }); });

it("records each refund made by hand, as Stripe lists it on the saved charge and account", async () => {
  const { db, rpc } = database();
  expect(await readChargeRefunds(db, client, "r", "q")).toBe(true);
  expect(list).toHaveBeenCalledWith({ payment_intent: "pi_1", limit: 100 }, { stripeAccount: "acct_venue" });
  expect(rpc).toHaveBeenCalledWith("saldo_record_dashboard_refund_v1", { p_restaurant: "r", p_funding: "f", p_refund_id: "re_hand",
    p_refund_status: "succeeded", p_stripe_account: "acct_venue", p_livemode: false, p_payment_intent: "pi_1", p_currency: "mxn", p_amount_cents: 4000, p_claim: null });
  expect(rpc).toHaveBeenLastCalledWith("saldo_finish_charge_read_v1", { p_restaurant: "r", p_read: "q", p_generation: 2 });
});

it("lets the database judge a refund that says it is ours, and reads every page", async () => {
  list.mockResolvedValueOnce({ data: [{ ...byHand, id: "re_ours", metadata: { saldo_refund_attempt: ID } },
    { ...byHand, id: "re_owed", metadata: { saldo_refund_obligation: ID } }], has_more: true });
  const { db, rpc, named } = database();
  await readChargeRefunds(db, client, "r", "q");
  expect(list).toHaveBeenLastCalledWith(expect.objectContaining({ starting_after: "re_owed" }), { stripeAccount: "acct_venue" });
  expect(named().filter(name => name === "saldo_record_dashboard_refund_v1")).toHaveLength(3);
  expect(rpc.mock.calls.slice(0, 3).map(([, args]) => args)).toMatchObject([{ p_refund_id: "re_ours", p_claim: ID },
    { p_refund_id: "re_owed", p_claim: ID }, { p_refund_id: "re_hand", p_claim: null }]);
});

it("keeps the charge queued while one of ours has no recorded answer", async () => {
  const { db, named } = database(queued, { saldo_record_dashboard_refund_v1: { data: { outcome: "unsettled" }, error: null } });
  expect(await readChargeRefunds(db, client, "r", "q")).toBe(false);
  expect(named()).not.toContain("saldo_finish_charge_read_v1");
});

it("stays queued when Stripe's list is incomplete, a refund does not match, or the write fails", async () => {
  list.mockResolvedValue({ data: [], has_more: true });
  const partial = database();
  await expect(readChargeRefunds(partial.db, client, "r", "q")).rejects.toThrow("Incomplete refunds");
  expect(partial.rpc).not.toHaveBeenCalled();
  list.mockResolvedValue({ data: [byHand], has_more: false });
  for (const message of ["saldo_refused:refund_mismatch", "offline"]) {
    const { db, named } = database(queued, { saldo_record_dashboard_refund_v1: { data: null, error: { message } } });
    await expect(readChargeRefunds(db, client, "r", "q")).rejects.toThrow(message.split(":").at(-1));
    expect(named()).not.toContain("saldo_finish_charge_read_v1");
  }
  await expect(readChargeRefunds(database({ ...queued, livemode: true }).db, client, "r", "q")).rejects.toThrow("other Stripe mode");
});

it("answers whether the charge is a top-up's, from the database and never from the event's figures", async () => {
  const refund = { ...byHand, amount: 1 } as unknown as Stripe.Refund;
  const { db, rpc } = database();
  expect(await recordChargeRefunds(db, refund, "acct_venue", false, client)).toBe(true);
  expect(rpc).toHaveBeenCalledWith("saldo_queue_charge_read_v1", { p_stripe_account: "acct_venue", p_livemode: false, p_payment_intent: "pi_1" });
  expect(rpc).toHaveBeenCalledWith("saldo_record_dashboard_refund_v1", expect.objectContaining({ p_amount_cents: 4000 }));
  const order = database(queued, { saldo_queue_charge_read_v1: { data: null, error: null } });
  expect(await recordChargeRefunds(order.db, refund, "acct_venue", false, client)).toBe(false);
  expect(await recordChargeRefunds(db, refund, undefined, false, client)).toBe(false);
  expect(await recordChargeRefunds(db, { ...refund, payment_intent: null }, "acct_venue", false, client)).toBe(false);
});

it("is not acknowledged until it is queued, and is left to recovery once it is", async () => {
  const refund = byHand as unknown as Stripe.Refund;
  const down = database(queued, { saldo_queue_charge_read_v1: { data: null, error: { message: "offline" } } });
  await expect(recordChargeRefunds(down.db, refund, "acct_venue", false, client)).rejects.toThrow("offline");
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  list.mockRejectedValue(new Error("Stripe is down"));
  expect(await recordChargeRefunds(database().db, refund, "acct_venue", false, client)).toBe(true);
  await expect(readQueuedCharge(database().db, client, "r", "f")).resolves.toBeUndefined();
  expect(logged).toHaveBeenCalledTimes(2);
  logged.mockRestore();
});
