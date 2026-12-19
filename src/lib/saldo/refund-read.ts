import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { everyRowIn } from "@/lib/paged";
import type { SaldoDebt, SaldoRefundRead, SaldoTopup } from "./refund-view";

/** Newest first, on each list; the screen says when there are more. */
export const REFUND_LIST = 100;

/** A failed read is an error, never an empty list: "nothing owed" must be true. */
async function rows<T>(read: PromiseLike<{ data: T; error: { message: string } | null }>, what: string): Promise<T> {
  const { data, error } = await read;
  if (error) throw new Error(`Could not read ${what}: ${error.message}`);
  return data;
}

/** What the restaurant still owes customers for Saldo, card or no card. */
export async function saldoDebts(db: SupabaseClient, restaurantId: string): Promise<Pick<SaldoRefundRead, "debts" | "moreDebts">> {
  const columns = "id, amount_cents, status, created_at";
  const [refunds, obligations] = await Promise.all([
    rows(db.from("saldo_refunds").select(columns).eq("restaurant_id", restaurantId)
      .in("status", ["pending", "failed"]).order("created_at", { ascending: false }).limit(REFUND_LIST + 1), "the refunds owed"),
    rows(db.from("saldo_refund_obligations").select(columns).eq("restaurant_id", restaurantId)
      .in("status", ["due", "retrying", "failed"]).order("created_at", { ascending: false }).limit(REFUND_LIST + 1), "the top-ups owed back"),
  ]);
  const owed = [
    ...(refunds ?? []).map(row => ({ kind: "refund" as const, ...row })),
    ...(obligations ?? []).map(row => ({ kind: "obligation" as const, ...row })),
  ].sort((a, b) => b.created_at.localeCompare(a.created_at));
  const shown = owed.slice(0, REFUND_LIST);
  const ids = (kind: SaldoDebt["kind"]): string[] => shown.filter(row => row.kind === kind).map(row => row.id);
  const open = (column: "refund_id" | "obligation_id", wanted: string[]): Promise<{ owner: string }[]> =>
    everyRowIn(wanted, (slice, from, to) => db.from("saldo_refund_attempts").select(`owner:${column}`)
      .eq("restaurant_id", restaurantId).neq("status", "failed").in(column, slice).order("id").range(from, to)
      .returns<{ owner: string }[]>(), "the refund attempts");
  const waiting = new Set((await Promise.all([open("refund_id", ids("refund")), open("obligation_id", ids("obligation"))]))
    .flat().map(row => row.owner));
  return {
    // The same test saldo_settle_refund_v1 makes: failed, and no attempt Stripe may still pay.
    debts: shown.map(row => ({ kind: row.kind, id: row.id, amountCents: Number(row.amount_cents), createdAt: row.created_at,
      canSettle: row.status === "failed" && !waiting.has(row.id) })),
    moreDebts: owed.length > REFUND_LIST,
  };
}

/** One card's balance and its top-ups, each with what saldo_refund_load_v1 would still give back. */
export async function saldoTopups(db: SupabaseClient, restaurantId: string, digest: string): Promise<SaldoRefundRead["account"]> {
  const card = await rows(db.from("loyalty_cards").select("id")
    .eq("restaurant_id", restaurantId).eq("credential_digest", digest).maybeSingle(), "the card");
  if (!card) return null;
  const account = await rows(db.from("saldo_accounts").select("id, status")
    .eq("restaurant_id", restaurantId).eq("card_id", card.id).maybeSingle(), "the balance account");
  if (!account) return null;
  const [found, balance] = await Promise.all([
    rows(db.from("saldo_fundings").select("id, entry_id, rail, amount_cents, credited_at")
      .eq("restaurant_id", restaurantId).eq("account_id", account.id).eq("status", "credited")
      .order("credited_at", { ascending: false }).limit(REFUND_LIST + 1), "the top-ups"),
    rows(db.rpc("saldo_balance_v1", { p_restaurant: restaurantId, p_account: account.id }), "the balance"),
  ]);
  const availableCents = Number((balance as { available_cents?: number } | null)?.available_cents);
  if (!Number.isSafeInteger(availableCents)) throw new Error("Could not read the balance: no figure");
  const fundings = (found ?? []).slice(0, REFUND_LIST);
  const mine = (table: string, columns: string) => db.from(table).select(columns).eq("restaurant_id", restaurantId);
  const lots = await everyRowIn(fundings.map(f => f.entry_id as string), (slice, from, to) =>
    mine("saldo_lots", "id, entry_id, amount_cents").eq("kind", "paid").in("entry_id", slice).order("id").range(from, to)
      .returns<{ id: string; entry_id: string; amount_cents: number }[]>(), "the top-ups' value");
  const lotIds = lots.map(lot => lot.id);
  const moves = (table: string): Promise<{ lot_id: string; amount_cents: number }[]> => everyRowIn(lotIds, (slice, from, to) =>
    mine(table, "lot_id, amount_cents").in("lot_id", slice).order("id").range(from, to)
      .returns<{ lot_id: string; amount_cents: number }[]>(), "what was used of each top-up");
  const [draws, returns, refunds] = await Promise.all([
    moves("saldo_lot_draws"), moves("saldo_lot_returns"),
    everyRowIn(fundings.map(f => f.id as string), (slice, from, to) =>
      mine("saldo_refunds", "funding_id, amount_cents").in("funding_id", slice).order("id").range(from, to)
        .returns<{ funding_id: string; amount_cents: number }[]>(), "the refunds so far"),
  ]);
  const sum = (list: { amount_cents: number }[]): number => list.reduce((total, row) => total + Number(row.amount_cents), 0);
  const topups = fundings.map((funding): SaldoTopup => {
    const lot = lots.find(row => row.entry_id === funding.entry_id);
    if (!lot) throw new Error("Could not read the top-ups: one has no value on the balance");
    const left = Number(lot.amount_cents) - sum(draws.filter(row => row.lot_id === lot.id)) + sum(returns.filter(row => row.lot_id === lot.id));
    return { fundingId: funding.id, createdAt: funding.credited_at, rail: funding.rail, amountCents: Number(funding.amount_cents),
      leftCents: Math.max(0, Math.min(left, availableCents)), givenBackCents: sum(refunds.filter(row => row.funding_id === funding.id)) };
  });
  return { frozen: account.status === "frozen", availableCents, topups, moreTopups: (found ?? []).length > REFUND_LIST };
}
