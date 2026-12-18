import { codeDigest } from "@/lib/loyalty/credential";
import { normalizeCode } from "@/lib/loyalty/code";
import { resolveCheckoutPages } from "@/lib/whole-bill-pages";
import { callSaldo, type SaldoDb } from "./call";
import type { SaldoRefusal } from "./refusal";
import type { SaldoResult } from "./types";

/** The other tender of a sale paid partly with saldo. Online cards are not one (`online_mixed`). */
export type RestMethod = "cash" | "card";

/** A frozen sale and the balance held for it (schema.sql, "Saldo, PR 4 of 6"). */
export interface SaldoQuote {
  quote_id: string;
  target: "till" | "bill" | "diner";
  status: "open" | "settled" | "cancelled";
  total_cents: number;
  saldo_cents: number;
  /** What the other tender still has to bring, tips included. */
  rest_cents: number;
  tip_cents: number;
  expires_at: string;
  replayed: boolean;
}

/** A sale the balance paid, whole or in part. */
export interface SaldoSettlement {
  outcome: "settled";
  quote_id: string;
  order_ids: string[];
  total_cents: number;
  saldo_cents: number;
  rest_cents: number;
  tip_cents: number;
  rest_method: RestMethod | null;
  /** What the card can still spend. */
  remaining_cents: number;
  payments: { id: string; method: "saldo" | RestMethod; amount_cents: number }[];
  replayed: boolean;
}

export type SpendCard =
  | { ok: true; accountId: string; digest: string }
  | { ok: false; refusal: SaldoRefusal | null };

/**
 * The account behind a card's code, to spend from. Reads only: unlike a load
 * it opens no account and records no terms, and it never asks whether saldo is
 * on, since a switch or a downgrade does not touch what a customer holds. The
 * code is the credential; only its keyed digest leaves this function, and it
 * is never logged. A card without an account answers like an unknown one.
 */
export async function spendCard(db: SaldoDb, restaurantId: string, rawCode: unknown): Promise<SpendCard> {
  const code = typeof rawCode === "string" ? normalizeCode(rawCode) : null;
  if (!code) return { ok: false, refusal: "credential" };
  const digest = codeDigest(code);
  const { data: card, error } = await db.from("loyalty_cards").select("id")
    .eq("restaurant_id", restaurantId).eq("credential_digest", digest).maybeSingle();
  if (error) return { ok: false, refusal: null };
  if (!card) return { ok: false, refusal: "credential" };
  const { data: account, error: accountError } = await db.from("saldo_accounts").select("id")
    .eq("restaurant_id", restaurantId).eq("card_id", card.id).maybeSingle();
  if (accountError) return { ok: false, refusal: null };
  return account ? { ok: true, accountId: account.id, digest } : { ok: false, refusal: "credential" };
}

/**
 * The most the customer wants taken from their balance, in centavos. Absent
 * means all it can pay; the amount itself is always the SQL's. Undefined when
 * what arrived is not an amount.
 */
export function spendCeiling(value: unknown): number | null | undefined {
  if (value === undefined || value === null) return null;
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= 10_000_000 ? value : undefined;
}

/** Ask once more when the card page in the way turns out to be closed at Stripe. */
async function pastDeadPage<T>(restaurantId: string, orderIds: string[], call: () => Promise<SaldoResult<T>>): Promise<SaldoResult<T>> {
  const first = await call();
  if (first.ok || first.refusal !== "paying") return first;
  return await resolveCheckoutPages(restaurantId, { orderIds }) === "closed" ? await call() : first;
}

interface Spender { userId: string; email: string }

export function quoteTill(db: SaldoDb, restaurantId: string, card: { accountId: string; digest: string }, staff: Spender,
  sale: { posRef: string; totalCents: number; tipCents: number; ceilingCents: number | null }, key: string): Promise<SaldoResult<SaldoQuote>> {
  return callSaldo(db, "saldo_quote_till_v1", { p_restaurant: restaurantId, p_account: card.accountId, p_digest: card.digest,
    p_user: staff.userId, p_actor: staff.email, p_ref: sale.posRef, p_total_cents: sale.totalCents, p_tip_cents: sale.tipCents,
    p_ceiling_cents: sale.ceilingCents, p_client_key: key });
}

export function quoteBill(db: SaldoDb, restaurantId: string, card: { accountId: string; digest: string }, staff: Spender,
  bill: { tableId: string | null; orderIds: string[]; tipCents: number; ceilingCents: number | null }, key: string): Promise<SaldoResult<SaldoQuote>> {
  return pastDeadPage(restaurantId, bill.orderIds, () => callSaldo<SaldoQuote>(db, "saldo_quote_bill_v1", {
    p_restaurant: restaurantId, p_account: card.accountId, p_digest: card.digest, p_user: staff.userId, p_actor: staff.email,
    p_table: bill.tableId, p_orders: bill.orderIds, p_tip_cents: bill.tipCents, p_ceiling_cents: bill.ceilingCents, p_client_key: key }));
}

export function settleQuote(db: SaldoDb, restaurantId: string, quoteId: string, staff: Spender,
  rest: { method: RestMethod | null; terminalRef: string | null; cashShiftId: string | null; skipTicketEmail: boolean }): Promise<SaldoResult<SaldoSettlement>> {
  return callSaldo(db, "saldo_settle_quote_v1", { p_restaurant: restaurantId, p_quote: quoteId, p_user: staff.userId,
    p_actor: staff.email, p_method: rest.method, p_terminal: rest.terminalRef, p_shift: rest.cashShiftId,
    p_skip_email: rest.skipTicketEmail });
}

export function cancelQuote(db: SaldoDb, restaurantId: string, quoteId: string, userId: string):
  Promise<SaldoResult<{ quote_id: string; status: "cancelled" }>> {
  return callSaldo(db, "saldo_cancel_quote_v1", { p_restaurant: restaurantId, p_quote: quoteId, p_user: userId });
}

export function payBill(db: SaldoDb, restaurantId: string, card: { accountId: string; digest: string },
  bill: { tableId: string; orderIds: string[]; ceilingCents: number }, key: string): Promise<SaldoResult<SaldoSettlement>> {
  return pastDeadPage(restaurantId, bill.orderIds, () => callSaldo<SaldoSettlement>(db, "saldo_pay_bill_v1", {
    p_restaurant: restaurantId, p_account: card.accountId, p_digest: card.digest, p_table: bill.tableId,
    p_orders: bill.orderIds, p_ceiling_cents: bill.ceilingCents, p_client_key: key }));
}

/** Whether this key already paid: its retry is answered, not judged again. */
export async function alreadyPaid(db: SaldoDb, restaurantId: string, key: string): Promise<boolean> {
  const { data } = await db.from("saldo_quotes").select("id").eq("restaurant_id", restaurantId)
    .eq("client_key", key).eq("status", "settled").maybeSingle();
  return Boolean(data);
}

/** The sale a till quote settled, for a retry of the same reference. */
export async function tillQuoteSettled(db: SaldoDb, restaurantId: string, quoteId: string, posRef: string):
  Promise<{ rest_method: RestMethod | null; result: SaldoSettlement } | null | undefined> {
  const { data, error } = await db.from("saldo_quotes").select("rest_method, result").eq("restaurant_id", restaurantId)
    .eq("id", quoteId).eq("pos_ref", posRef).eq("status", "settled").maybeSingle();
  return error ? undefined : data as { rest_method: RestMethod | null; result: SaldoSettlement } | null;
}

/** A settlement in pesos, as the routes answer it. */
export const settlementAnswer = (s: SaldoSettlement) => ({ ok: true, quoteId: s.quote_id, orderIds: s.order_ids,
  totalCents: s.total_cents, saldoCents: s.saldo_cents, restCents: s.rest_cents, tipCents: s.tip_cents,
  restMethod: s.rest_method, remainingCents: s.remaining_cents, replayed: s.replayed });

export const quoteAnswer = (q: SaldoQuote) => ({ quoteId: q.quote_id, status: q.status, totalCents: q.total_cents,
  saldoCents: q.saldo_cents, restCents: q.rest_cents, tipCents: q.tip_cents, expiresAt: q.expires_at, replayed: q.replayed });
