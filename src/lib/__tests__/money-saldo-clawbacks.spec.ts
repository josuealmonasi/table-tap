import { expect, it } from "vitest";
import { checkSaldoClawbacks } from "../../../scripts/money-saldo-clawbacks.mjs";

type Rows = Record<string, Record<string, unknown>[]>;

async function audit(tables: Rows, failing?: string) {
  const said: { ok: string[]; bad: string[] } = { ok: [], bad: [] };
  const db = { from: (table: string) => ({ select: () => table }) };
  const all = async (build: () => string) => {
    const table = build();
    return table === failing ? { data: null, error: { message: "down" } } : { data: tables[table] ?? [], error: null };
  };
  await checkSaldoClawbacks(db, all, { ok: (w: string) => said.ok.push(w), bad: (w: string) => said.bad.push(w) });
  return said;
}

const charge = (n: number) => ({ stripe_account_id: "acct", livemode: false, stripe_payment_intent: `pi_${n}` });
const claw = { restaurant_id: "r", account_id: "a", source: "dispute", dispute_id: null as string | null, stripe_refund_id: null as string | null };
const open = { ...claw, id: "c1", funding_id: "f1", lot_id: "p1", dispute_id: "d1", amount_cents: 5000, status: "open", frozen_cents: 4000, debited_cents: 0, shortfall_cents: 1000 };
const gone = { ...claw, id: "c2", funding_id: "f2", lot_id: "p2", source: "refund", stripe_refund_id: "re_1", amount_cents: 3000, status: "applied", frozen_cents: 0, debited_cents: 3000, shortfall_cents: 0 };
const back = { ...claw, id: "c3", funding_id: "f2", lot_id: "p2", source: "refund", stripe_refund_id: "re_2", amount_cents: 500, status: "released", frozen_cents: 0, debited_cents: 0, shortfall_cents: 0 };
const entry = (id: string, kind: string, ref: string, cents: number) => ({ id, account_id: "a", kind, amount_cents: cents, source_type: "saldo_clawback", source_ref: ref });
const books: Rows = {
  saldo_clawbacks: [open, gone, back],
  saldo_entries: [entry("e2", "clawback", "c2:1", 3000), entry("e3", "clawback", "c3:1", 500), entry("e4", "clawback_reversal", "c3:2", 500)],
  saldo_lots: [{ id: "p1", account_id: "a", entry_id: "l1", kind: "paid", amount_cents: 5000 }, { id: "p2", account_id: "a", entry_id: "l2", kind: "paid", amount_cents: 4000 }],
  saldo_lot_draws: [{ id: "w1", entry_id: "spend", lot_id: "p1", amount_cents: 1000 }, { id: "w2", entry_id: "e2", lot_id: "p2", amount_cents: 3000 },
    { id: "w3", entry_id: "e3", lot_id: "p2", amount_cents: 500 }],
  saldo_lot_returns: [{ id: "b1", entry_id: "e4", draw_id: "w3", lot_id: "p2", amount_cents: 500 }],
  saldo_fundings: [{ id: "f1", account_id: "a", status: "credited", entry_id: "l1", ...charge(1) }, { id: "f2", account_id: "a", status: "credited", entry_id: "l2", ...charge(2) }],
  stripe_disputes: [{ id: "d1", ...charge(1) }],
  stripe_dispute_movements: [{ id: "m1", dispute_id: "d1", currency: "MXN", amount_minor: -5000 }],
};

it("passes a frozen dispute, a dashboard refund and one put back", async () => {
  const said = await audit(books);
  expect(said.bad).toEqual([]);
  expect(said.ok).toHaveLength(5);
});

it.each<[string, Rows, RegExp]>([
  ["parts that do not add up", { saldo_clawbacks: [{ ...open, shortfall_cents: 0 }, gone, back] }, /do not add to their amount/],
  ["an open dispute that debited", { saldo_clawbacks: [{ ...open, frozen_cents: 0, debited_cents: 4000 }, gone, back] }, /do not add to their amount/],
  ["a debit taken twice", { saldo_entries: [...books.saldo_entries, entry("e5", "clawback", "c2:2", 3000)] }, /do not match their debits/],
  ["a debit on another lot", { saldo_lot_draws: books.saldo_lot_draws.map(d => d.id === "w2" ? { ...d, lot_id: "p1" } : d) }, /do not match their debits/],
  ["a reversal of somebody else's draw", { saldo_lot_returns: [{ ...books.saldo_lot_returns[0], draw_id: "w2" }] }, /do not match their debits/],
  ["a debit without its clawback", { saldo_entries: [...books.saldo_entries, entry("e6", "clawback", "c9:1", 1)] }, /1 debit\(s\) without one/],
  ["more frozen than is left", { saldo_lot_draws: [...books.saldo_lot_draws, { id: "w9", entry_id: "later", lot_id: "p1", amount_cents: 1 }] }, /more frozen than they hold/],
  ["a refund of ours counted as the dashboard's", { saldo_refund_attempts: [{ id: "t", stripe_refund_id: "re_1" }] }, /counted twice/],
  ["a dispute that froze nothing", { saldo_clawbacks: [gone, back] }, /took money and froze nothing/],
])("catches %s", async (_what, wrong, message) => {
  expect((await audit({ ...books, ...wrong })).bad.join()).toMatch(message);
});

it("never calls a failed page an empty table", async () => {
  const said = await audit(books, "stripe_disputes");
  expect(said.ok).toEqual([]);
  expect(said.bad.join()).toContain("stripe_disputes: down");
});
