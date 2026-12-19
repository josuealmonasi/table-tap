import { expect, it } from "vitest";
import { checkSaldoRefunds } from "../../../scripts/money-saldo-refunds.mjs";

type Rows = Record<string, Record<string, unknown>[]>;

async function audit(tables: Rows, failing?: string) {
  const said: { ok: string[]; bad: string[] } = { ok: [], bad: [] };
  const db = { from: (table: string) => ({ select: () => table }) };
  const all = async (build: () => string) => {
    const table = build();
    return table === failing ? { data: null, error: { message: "down" } } : { data: tables[table] ?? [], error: null };
  };
  await checkSaldoRefunds(db, all, { ok: (w: string) => said.ok.push(w), bad: (w: string) => said.bad.push(w) });
  return said;
}

const r = { restaurant_id: "r" };
const charge = { stripe_account_id: "acct", livemode: false, stripe_payment_intent: "pi" };
const [online, cash] = [
  { ...r, ...charge, id: "f1", account_id: "a", rail: "stripe_checkout", status: "credited", entry_id: "l1", amount_cents: 5000 },
  { ...r, id: "f2", account_id: "a", rail: "cash", status: "credited", entry_id: "l2", amount_cents: 3000 }];
const owed = { ...r, ...charge, id: "f3", account_id: "a", rail: "stripe_checkout", status: "refund_due", entry_id: null, amount_cents: 2000 };
const sent = { ...r, id: "x1", account_id: "a", funding_id: "f1", lot_id: "p1", entry_id: "e1", rail: "stripe_checkout", amount_cents: 4000, status: "succeeded" };
const handed = { ...r, id: "x2", account_id: "a", funding_id: "f2", lot_id: "p2", entry_id: "e2", rail: "cash", amount_cents: 3000, status: "succeeded" };
const first = { ...r, ...charge, id: "t1", refund_id: "x1", obligation_id: null, attempt_no: 1, funding_id: "f1", amount_cents: 4000, status: "failed", stripe_refund_id: "re_1" };
const second = { ...first, id: "t2", attempt_no: 2, status: "succeeded", stripe_refund_id: "re_2" };
const payout = { ...r, id: "y1", refund_id: "x2", obligation_id: null, method: "cash", amount_cents: 3000, cash_shift_id: "s", terminal_ref: null, paid_at: "2026-12-18T12:00:00Z" };
const byTerminal = { ...payout, id: "y2", refund_id: null, obligation_id: "o1", method: "terminal", amount_cents: 2000, cash_shift_id: null, terminal_ref: "RETURN-1" };
const entry = (id: string, ref: string, cents: number) => ({ ...r, id, account_id: "a", kind: "refund", amount_cents: cents, source_type: "saldo_refund", source_ref: ref });
const books: Rows = {
  saldo_refunds: [sent, handed], saldo_refund_attempts: [first, second], saldo_refund_payouts: [payout, byTerminal],
  saldo_refund_obligations: [{ ...r, id: "o1", funding_id: "f3", amount_cents: 2000, status: "refunded", stripe_refund_id: "re_3" }],
  saldo_entries: [entry("e1", "x1", 4000), entry("e2", "x2", 3000)],
  saldo_lots: [{ id: "p1", entry_id: "l1", kind: "paid" }, { id: "p2", entry_id: "l2", kind: "paid" }],
  saldo_lot_draws: [{ id: "d1", entry_id: "e1", lot_id: "p1", amount_cents: 4000 }, { id: "d2", entry_id: "e2", lot_id: "p2", amount_cents: 3000 }],
  saldo_fundings: [online, cash, owed],
  cash_shifts: [{ ...r, id: "s", currency: "MXN", opened_at: "2026-12-18T10:00:00Z", closed_at: null }],
};

it("passes a refund that failed and was sent again, one in cash and an obligation paid by hand", async () => {
  const said = await audit(books);
  expect(said.bad).toEqual([]);
  expect(said.ok).toHaveLength(5);
});

it("passes open and failed cases, which nothing has paid", async () => {
  const said = await audit({ ...books, saldo_refunds: [{ ...sent, status: "pending" }, handed],
    saldo_refund_attempts: [first, { ...second, status: "pending", stripe_refund_id: null }],
    saldo_refund_payouts: [payout], saldo_refund_obligations: [{ ...books.saldo_refund_obligations[0], status: "failed" }] });
  expect(said.bad).toEqual([]);
});

it.each<[string, Rows, RegExp]>([
  ["a refund without its debit", { saldo_entries: [entry("e2", "x2", 3000)] }, /1 saldo refund\(s\) that do not match/],
  ["a debit without its refund", { saldo_entries: [...books.saldo_entries, entry("e3", "x9", 1)] }, /1 debit\(s\) without a refund/],
  ["a draw on another top-up's lot", { saldo_lot_draws: [{ id: "d1", entry_id: "e1", lot_id: "p2", amount_cents: 4000 }, books.saldo_lot_draws[1]] }, /do not match their debit/],
  ["more given back than came in", { saldo_fundings: [{ ...online, amount_cents: 3999 }, cash, owed] }, /refunded for more than they brought in/],
  ["a refund sent by Stripe and paid by hand", { saldo_refund_payouts: [...books.saldo_refund_payouts, { ...payout, id: "y3", refund_id: "x1", amount_cents: 4000 }] }, /do not add up: x1/],
  ["a failed refund somebody paid", { saldo_refund_obligations: [{ ...books.saldo_refund_obligations[0], status: "failed" }] }, /do not add up: o1/],
  ["a settled refund nothing paid", { saldo_refund_payouts: [byTerminal] }, /do not add up: x2/],
  ["an attempt on another charge", { saldo_refund_attempts: [first, { ...second, stripe_payment_intent: "pi_other" }] }, /1 attempt\(s\) on another charge/],
  ["one Stripe refund counted twice", { saldo_refund_attempts: [first, { ...second, stripe_refund_id: "re_3" }] }, /1 Stripe refund\(s\) counted twice/],
  ["cash outside its shift", { cash_shifts: [{ ...books.cash_shifts[0], closed_at: "2026-12-18T11:00:00Z" }] }, /without their evidence/],
])("fails %s", async (_name, change, message) => {
  expect((await audit({ ...books, ...change })).bad.join("\n")).toMatch(message);
});

it("fails when a source could not be read", async () => {
  for (const table of Object.keys(books)) expect((await audit(books, table)).bad, table).toHaveLength(1);
});
