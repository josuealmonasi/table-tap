import { describe, expect, it } from "vitest";
import { checkSaldo } from "../../../scripts/money-saldo.mjs";

type Rows = Record<string, unknown[]>;

/** Run the saldo audit over fixed tables and collect what it says. */
async function audit(tables: Rows, failing?: string) {
  const said: { ok: string[]; bad: string[] } = { ok: [], bad: [] };
  const db = { from: (table: string) => ({ select: () => table }) };
  const all = async (build: () => string) => {
    const table = build();
    return table === failing ? { data: null, error: { message: "down" } } : { data: tables[table] ?? [], error: null };
  };
  await checkSaldo(db, all, { ok: (w: string) => said.ok.push(w), bad: (w: string) => said.bad.push(w) });
  return said;
}

const account = "acc-1";
const books: Rows = {
  saldo_entries: [
    { id: "e1", account_id: account, kind: "load", amount_cents: 50000, delta_cents: 50000, paid_delta_cents: 50000, bonus_delta_cents: 0 },
    { id: "e2", account_id: account, kind: "bonus", amount_cents: 5000, delta_cents: 5000, paid_delta_cents: 0, bonus_delta_cents: 5000 },
    { id: "e3", account_id: account, kind: "spend", amount_cents: 8000, delta_cents: -8000, paid_delta_cents: -3000, bonus_delta_cents: -5000 },
  ],
  saldo_lots: [
    { id: "l1", account_id: account, entry_id: "e1", kind: "paid", amount_cents: 50000 },
    { id: "l2", account_id: account, entry_id: "e2", kind: "bonus", amount_cents: 5000 },
  ],
  saldo_lot_draws: [
    { id: "d1", account_id: account, entry_id: "e3", lot_id: "l2", amount_cents: 5000 },
    { id: "d2", account_id: account, entry_id: "e3", lot_id: "l1", amount_cents: 3000 },
  ],
  saldo_holds: [{ id: "h1", account_id: account, amount_cents: 1000, status: "active", expires_at: "2999-01-01T00:00:00Z" }],
};

describe("the saldo money audit", () => {
  it("passes books whose journal and lots agree", async () => {
    const said = await audit(books);
    expect(said.bad).toEqual([]);
    expect(said.ok).toHaveLength(4);
  });

  const returnedSale: Rows = { ...books,
    saldo_entries: [...books.saldo_entries,
      { id: "e4", account_id: account, kind: "return", amount_cents: 4000, delta_cents: 4000, paid_delta_cents: 3000, bonus_delta_cents: 1000 }],
    saldo_lot_returns: [{ id: "b1", lot_id: "l1", amount_cents: 3000 }, { id: "b2", lot_id: "l2", amount_cents: 1000 }] };

  it("counts a returned sale's saldo back in the lots it came from", async () => {
    expect((await audit(returnedSale)).bad).toEqual([]);
    expect((await audit({ ...returnedSale, saldo_lot_returns: [] })).bad.join()).toMatch(/journal and lots disagree/);
    expect((await audit({ ...returnedSale, saldo_lot_returns: [{ id: "b1", lot_id: "l1", amount_cents: 4000 }] })).bad.join())
      .toMatch(/overdrawn lot/);
  });

  it("catches a spend recorded as paid that drew bonus, a credit without its lot, and an overdrawn hold", async () => {
    const wrongSplit = { ...books, saldo_entries: books.saldo_entries.map(e =>
      (e as { id: string }).id === "e3" ? { ...(e as object), paid_delta_cents: -8000, bonus_delta_cents: 0 } : e) };
    expect((await audit(wrongSplit)).bad.join()).toMatch(/journal and lots disagree/);
    const noLot = { ...books, saldo_lots: books.saldo_lots.slice(0, 1) };
    expect((await audit(noLot)).bad.join()).toMatch(/without their lot/);
    const overheld = { ...books, saldo_holds: [{ ...(books.saldo_holds[0] as object), amount_cents: 47001 }] };
    expect((await audit(overheld)).bad.join()).toMatch(/active holds and disputed value above the balance/);
  });

  it("fails when a table cannot be read, never reporting an empty success", async () => {
    const said = await audit(books, "saldo_lots");
    expect(said.ok).toEqual([]);
    expect(said.bad.join()).toMatch(/cannot audit saldo: saldo_lots: down/);
  });
});
