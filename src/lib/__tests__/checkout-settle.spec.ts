import { beforeEach, describe, expect, it, vi } from "vitest";
import type Stripe from "stripe";

/**
 * Settling a card payment when the database does not answer.
 *
 * The webhook answers Stripe 200 unless settling throws, and Stripe only sends
 * an event again after a failure. So a write that failed and was read as
 * "nothing to settle" left the diner's money in Stripe, recorded nowhere, with
 * nothing that would ever ask again. And one count read as zero when it had
 * failed closed a divided bill while shares were still owed.
 */

interface Op { table: string; op: "select" | "update" | "insert" | "delete"; values?: unknown }
const ops: Op[] = [];
/** The answers the fake database gives, in order, per `table:op`. */
const script: Record<string, { data?: unknown; count?: number | null; error: { message: string } | null }[]> = {};

function answer(table: string, op: Op["op"]) {
  const queue = script[`${table}:${op}`] ?? [];
  return queue.shift() ?? { data: null, count: null, error: null };
}

/** Every database function called, with what it was handed. */
const rpcs: { fn: string; args: Record<string, unknown> }[] = [];

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    rpc: async (fn: string, args: Record<string, unknown>) => {
      rpcs.push({ fn, args });
      return (script[`rpc:${fn}`] ?? []).shift() ?? { data: fn === "close_divided_bill_v2" ? true : null, error: null };
    },
    from: (table: string) => {
      let op: Op["op"] = "select";
      const builder: Record<string, unknown> = {};
      for (const m of ["eq", "in", "is", "lt", "order", "limit", "select"]) builder[m] = () => builder;
      builder.update = (values: unknown) => { op = "update"; ops.push({ table, op, values }); return builder; };
      builder.insert = (values: unknown) => { op = "insert"; ops.push({ table, op, values }); return builder; };
      builder.delete = () => { op = "delete"; ops.push({ table, op }); return builder; };
      builder.maybeSingle = async () => answer(table, op);
      builder.single = async () => answer(table, op);
      builder.then = (resolve: (a: unknown) => unknown, reject: (e: unknown) => unknown) =>
        Promise.resolve(answer(table, op)).then(resolve, reject);
      return builder;
    },
  }),
}));

const closeSessions = vi.fn();
vi.mock("@/lib/table-session", () => ({ closeSessionsFor: (...args: unknown[]) => closeSessions(...args) }));
vi.mock("@/lib/stock-service", () => ({ releaseStock: async () => {} }));
// Our fee is the ledger's (`platform-fee.spec.ts`, `pnpm attack`); settling only has to ask for it.
const takeFee = vi.fn<(...args: unknown[]) => Promise<void>>(async () => {});
vi.mock("@/lib/platform-fee", () => ({
  takeFee: (...args: unknown[]) => takeFee(...args),
  releaseSessionFee: async () => {},
}));

vi.mock("@/lib/diner-checkout", () => ({
  verifyDinerCheckout: async () => {}, requireVerifiedCheckout: () => {},
}));

vi.mock("@/lib/diner-attempt", () => ({ finishDinerCheckout: async () => {} }));

const { settleCheckout: settleVerifiedCheckout } = await import("@/lib/checkout-settle");
const settleCheckout = (session: Stripe.Checkout.Session) =>
  settleVerifiedCheckout(session, { account: "acct_fixture", livemode: false });

const down = { data: null, count: null, error: { message: "canceling statement due to statement timeout" } };
const session = (metadata: Record<string, string>) =>
  ({ payment_status: "paid", payment_intent: "pi_test", metadata }) as unknown as Stripe.Checkout.Session;
const writes = (table: string) => ops.filter(o => o.table === table && o.op === "update");

const settledAs = (ids: string[]) => ({ data: { settled: ids, tip_on: ids[0] ?? null, not_settled: [] }, error: null });

beforeEach(() => {
  closeSessions.mockReset().mockResolvedValue(undefined);
  ops.length = 0;
  rpcs.length = 0;
  for (const k of Object.keys(script)) delete script[k];
});

describe("a pay-now order", () => {
  it("throws when settling it fails, so Stripe sends the event again", async () => {
    script["rpc:settle_single_card_order_v1"] = [down];
    await expect(settleCheckout(session({ order_id: "o1" }))).rejects.toThrow("Could not settle single card order");
    expect(ops.filter(o => o.op !== "select")).toEqual([]);
  });

  it("settles it and records its payment in one call, stamped with the payment", async () => {
    script["rpc:settle_single_card_order_v1"] = [{ data: "s1", error: null }];
    await settleCheckout(session({ order_id: "o1" }));
    expect(rpcs).toEqual([{ fn: "settle_single_card_order_v1", args: expect.objectContaining({
      p_order: "o1", p_intent: "pi_test", p_no_cost: false,
    }) }]);
    // Nothing marks it paid or writes the ledger outside that call.
    expect(writes("orders")).toEqual([]);
    expect(ops.filter(o => o.table === "payments")).toEqual([]);
  });
});

describe("a table's bill", () => {
  it("throws when settling it fails, and writes nothing", async () => {
    script["rpc:settle_card_orders_v2"] = [down];
    await expect(settleCheckout(session({ settle_order_ids: "o1,o2" }))).rejects.toThrow("could not mark it paid");
    expect(writes("orders")).toEqual([]);
  });

  it("hands the gratuity to the same call that records the money", async () => {
    script["rpc:settle_card_orders_v2"] = [settledAs(["o1", "o2"])];
    await settleCheckout(session({ settle_order_ids: "o1,o2", settle_tip: "7.5" }));
    expect(rpcs[0]).toEqual({ fn: "settle_card_orders_v2", args: expect.objectContaining({
      p_orders: ["o1", "o2"], p_tip: 7.5, p_tip_order: "o1", p_status: null,
    }) });
    // The tip is not added to an order a second time out here.
    expect(writes("orders").filter(o => JSON.stringify(o.values).includes('"tip"'))).toEqual([]);
  });
});

describe("one diner's share of a divided bill", () => {
  const SPLIT = { id: "s1", restaurant_id: "r1", session_id: "t1", shares: 2, status: "locked", locked_at: "2026-09-24T12:00:00Z" };
  const share = session({ split_id: "s1", split_share: "0", split_amount: "100", settle_tip: "10" });

  it("throws when the split cannot be read, before anything is written", async () => {
    script["bill_splits:select"] = [down];
    await expect(settleCheckout(share)).rejects.toThrow("could not read the split");
    expect(ops.filter(o => o.op !== "select")).toEqual([]);
    expect(rpcs).toEqual([]);
  });

  it("claims the share and records it with its tip in one call", async () => {
    script["bill_splits:select"] = [{ data: SPLIT, error: null }];
    script["rpc:settle_split_share_v2"] = [{ data: true, error: null }];
    script["bill_split_claims:select"] = [{ count: 1, error: null }];
    await settleCheckout(share);
    expect(rpcs[0]).toEqual({ fn: "settle_split_share_v2", args: {
      p_split: "s1", p_share: 0, p_amount: 100, p_tip: 10, p_intent: "pi_test",
    } });
    expect(writes("bill_split_claims")).toEqual([]);
  });

  // Two checkouts for one share, both paid: the second claims nothing, and its
  // money used to be recorded nowhere. Now it is owed back, whole.
  it("owes back a second, different charge on a share already paid, and settles nothing else with it", async () => {
    const withFood = session({ ...share.metadata, settle_order_ids: "o2" });
    script["bill_splits:select"] = [{ data: SPLIT, error: null }];
    script["rpc:settle_split_share_v2"] = [{ data: false, error: null }];
    script["rpc:record_duplicate_share"] = [{ data: "duplicate", error: null }];
    await settleCheckout(withFood);
    expect(rpcs.find(r => r.fn === "record_duplicate_share")?.args).toMatchObject({ p_split: "s1", p_intent: "pi_test" });
    expect(rpcs.some(r => r.fn === "settle_card_orders_v2")).toBe(false);
  });

  it("carries on when the charge it claimed is the same one delivered again", async () => {
    script["bill_splits:select"] = [{ data: SPLIT, error: null }];
    script["rpc:settle_split_share_v2"] = [{ data: false, error: null }];
    script["rpc:record_duplicate_share"] = [{ data: "repeat", error: null }];
    script["bill_split_claims:select"] = [{ count: 0, error: null }];
    await settleCheckout(share);
    expect(rpcs.map(r => r.fn)).toEqual(["settle_split_share_v2", "record_duplicate_share", "close_divided_bill_v2"]);
    expect(closeSessions).toHaveBeenCalled();
  });

  it("throws when the share cannot be claimed", async () => {
    script["bill_splits:select"] = [{ data: SPLIT, error: null }];
    script["rpc:settle_split_share_v2"] = [down];
    await expect(settleCheckout(share)).rejects.toThrow("could not mark it paid");
    expect(writes("orders")).toEqual([]);
  });

  it("finishes additional orders on retry after the share has already landed", async () => {
    const withFood = session({ ...share.metadata, settle_order_ids: "o2" });
    script["bill_splits:select"] = [{ data: SPLIT, error: null }, { data: SPLIT, error: null }];
    script["rpc:settle_split_share_v2"] = [{ data: true, error: null }, { data: false, error: null }];
    script["rpc:settle_card_orders_v2"] = [down, settledAs(["o2"])];
    script["bill_split_claims:select"] = [{ count: 1, error: null }];
    await expect(settleCheckout(withFood)).rejects.toThrow("could not mark it paid");
    await settleCheckout(withFood);
    expect(rpcs.filter(r => r.fn === "settle_card_orders_v2")).toHaveLength(2);
    expect(rpcs.at(-1)?.args.p_orders).toEqual(["o2"]);
  });

  it("refuses to close a thousand-peso bill covered by twenty pesos of shares", async () => {
    script["bill_splits:select"] = [{ data: SPLIT, error: null }];
    script["rpc:settle_split_share_v2"] = [{ data: true, error: null }];
    script["bill_split_claims:select"] = [{ count: 0, error: null }];
    script["rpc:close_divided_bill_v2"] = [{ data: false, error: null }];
    await expect(settleCheckout(share)).rejects.toThrow("shares do not cover");
    expect(writes("orders")).toEqual([]);
    expect(writes("bill_splits")).toEqual([]);
    expect(closeSessions).not.toHaveBeenCalled();
  });

  it("closes the bill when the last share is paid", async () => {
    script["bill_splits:select"] = [{ data: SPLIT, error: null }];
    script["rpc:settle_split_share_v2"] = [{ data: true, error: null }];
    script["bill_split_claims:select"] = [{ count: 0, error: null }];
    await settleCheckout(share);
    expect(rpcs).toContainEqual({ fn: "close_divided_bill_v2", args: { p_split: "s1" } });
    expect(writes("orders")).toEqual([]);
  });

  it("closes it on a repeated delivery too, when the first one's close failed", async () => {
    script["bill_splits:select"] = [{ data: SPLIT, error: null }];
    script["rpc:settle_split_share_v2"] = [{ data: false, error: null }]; // already claimed
    script["bill_split_claims:select"] = [{ count: 0, error: null }];
    await settleCheckout(share);
    expect(rpcs).toContainEqual({ fn: "close_divided_bill_v2", args: { p_split: "s1" } });
  });

  it("retries closing the sitting even when its orders were already marked paid", async () => {
    script["bill_splits:select"] = [{ data: SPLIT, error: null }, { data: SPLIT, error: null }];
    script["rpc:settle_split_share_v2"] = [{ data: true, error: null }, { data: false, error: null }];
    script["bill_split_claims:select"] = [{ count: 0, error: null }, { count: 0, error: null }];
    script["rpc:close_divided_bill_v2"] = [down, { data: true, error: null }];
    await expect(settleCheckout(share)).rejects.toThrow("could not close the divided bill");
    await settleCheckout(share);
    expect(closeSessions).toHaveBeenCalledWith([{ session_id: SPLIT.session_id }], "paid");
  });

  it("throws when closing the bill fails, so Stripe sends the event again", async () => {
    script["bill_splits:select"] = [{ data: SPLIT, error: null }];
    script["rpc:settle_split_share_v2"] = [{ data: true, error: null }];
    script["bill_split_claims:select"] = [{ count: 0, error: null }];
    script["rpc:close_divided_bill_v2"] = [down];
    await expect(settleCheckout(share)).rejects.toThrow("could not close the divided bill");
  });

  it("leaves the bill open when the unpaid shares cannot be counted — never marks the food paid", async () => {
    script["bill_splits:select"] = [{ data: SPLIT, error: null }];
    script["rpc:settle_split_share_v2"] = [{ data: true, error: null }];
    script["bill_split_claims:select"] = [down];
    await expect(settleCheckout(share)).rejects.toThrow("could not count the unpaid shares");
    expect(writes("orders").filter(o => JSON.stringify(o.values).includes('"paid":true'))).toEqual([]);
    expect(writes("bill_splits")).toEqual([]);
  });
});

it("E4 a ninety-peso coupon bill records its charge without a later full-total coupon write", async () => {
  script["rpc:settle_card_orders_v2"] = [settledAs(["o1", "o2"])];
  await settleCheckout({ ...session({ settle_order_ids: "o1,o2", settle_coupon: "TEN", settle_discount: "10" }), amount_total: 9000 });
  expect(rpcs[0]).toMatchObject({ fn: "settle_card_orders_v2", args: { p_orders: ["o1", "o2"], p_charged: 90 } });
  expect(writes("orders")).toEqual([]);
  expect(writes("coupon_redemptions")).toEqual([]);
});

it("E4 a coupon-free bill retains its whole charge, including the new tip", async () => {
  script["rpc:settle_card_orders_v2"] = [settledAs(["o1"])];
  await settleCheckout({ ...session({ settle_order_ids: "o1", settle_tip: "7.5" }), amount_total: 10750 });
  expect(rpcs[0].args).toMatchObject({ p_charged: 107.5, p_tip: 7.5 });
});
it("E4 a split records its share, tip and later orders without counting or losing money twice", async () => {
  script["bill_splits:select"] = [{ data: { id: "s1", session_id: "t1" }, error: null }];
  script["rpc:settle_split_share_v2"] = [{ data: true, error: null }];
  script["rpc:settle_card_orders_v2"] = [settledAs(["later"])];
  script["bill_split_claims:select"] = [{ count: 1, error: null }];
  await settleCheckout({ ...session({ split_id: "s1", split_share: "0", split_amount: "30", settle_tip: "2", settle_order_ids: "later" }), amount_total: 5000 });
  expect(rpcs[0].args).toMatchObject({ p_amount: 30, p_tip: 2 });
  expect(rpcs[1].args).toMatchObject({ p_charged: 18, p_tip: 0 });
});
it("E4 account settlement keeps its original frozen checkout and payment", async () => {
  await settleCheckout({ ...session({ account_checkout: "account1" }), amount_total: 10750 });
  expect(rpcs).toEqual([{ fn: "account_checkout_settle_v2", args: { p_checkout: "account1", p_intent: "pi_test" } }]);
});

it("routes a complete no-cost single order without taking a fee or writing a card receipt", async () => {
  takeFee.mockClear();
  await settleCheckout({
    ...session({ order_id: "o1" }), id: "cs_free", amount_total: 0, status: "complete",
    payment_status: "no_payment_required", payment_intent: null,
  });
  expect(rpcs).toEqual([{ fn: "settle_single_card_order_v1", args: {
    p_session: "cs_free", p_order: "o1", p_no_cost: true, p_intent: null,
  } }]);
  expect(takeFee).not.toHaveBeenCalled();
});
