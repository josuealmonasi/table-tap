import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ available: vi.fn(), balance: vi.fn() }));
vi.mock("../ledger", () => ({ saldoAvailable: mocks.available, readBalance: mocks.balance }));
import type { SaldoDb } from "../call";
import { cardSaldo } from "../card-balance";

type Row = { data: unknown; error: { message: string } | null };
let tables: Record<string, Row>;
const db = { from: (table: string) => {
  const query: Record<string, unknown> = { maybeSingle: async () => tables[table] };
  for (const step of ["select", "eq", "order", "limit"]) query[step] = () => query;
  return query;
} } as unknown as SaldoDb;
const read = () => cardSaldo(db, "r", "c");

beforeEach(() => {
  mocks.available.mockResolvedValue(true);
  mocks.balance.mockResolvedValue({ ok: true, data: { available_cents: 5000 } });
  tables = {
    restaurants: { data: { stripe_account_id: "acct", stripe_charges_enabled: true }, error: null },
    saldo_accounts: { data: { id: "a", status: "active" }, error: null },
    saldo_fundings: { data: { folio: 12, amount_cents: 10000, credited_at: new Date(Date.now() - 59 * 60_000).toISOString() }, error: null },
  };
});

it("shows a balance, its last receipt and the top-up", async () => {
  expect(await read()).toEqual({ availableCents: 5000, frozen: false, canTopUp: true, lastTopup: { folio: 12, amountCents: 10000 } });
});

it("keeps showing a balance once Saldo is off, without a top-up", async () => {
  mocks.available.mockResolvedValue(false);
  expect(await read()).toMatchObject({ availableCents: 5000, canTopUp: false });
});

it("shows nothing without a balance, unless one could be started", async () => {
  tables.saldo_accounts.data = null;
  expect(await read()).toEqual({ availableCents: null, frozen: false, canTopUp: true, lastTopup: null });
  tables.restaurants.data = { stripe_account_id: "acct", stripe_charges_enabled: false };
  expect(await read()).toBeNull();
});

it("keeps the receipt number from whoever holds a frozen card", async () => {
  tables.saldo_accounts.data = { id: "a", status: "frozen" };
  expect(await read()).toEqual({ availableCents: 5000, frozen: true, canTopUp: false, lastTopup: null });
});

it.each(["restaurants", "saldo_accounts", "saldo_fundings"])("fails rather than hide a balance when %s cannot be read", async table => {
  tables[table] = { data: null, error: { message: "down" } };
  await expect(read()).rejects.toThrow();
});

it("stops showing the receipt number an hour after the top-up", async () => {
  (tables.saldo_fundings.data as { credited_at: string }).credited_at = new Date(Date.now() - 61 * 60_000).toISOString();
  expect(await read()).toEqual({ availableCents: 5000, frozen: false, canTopUp: true, lastTopup: null });
});
