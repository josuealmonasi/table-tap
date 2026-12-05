import { ordersTipBase } from "@/lib/tip-base";
import { readAccountCredits, withAccountCredits } from "@/lib/account-credit-history";
import { unresolvedAccounts } from "@/lib/account-checkout-state";
import { createAdminClient } from "@/lib/supabase/admin";
import { everyRow } from "@/lib/paged";
import { DEFAULT_TIME_ZONE } from "@/lib/open-menus";
import { byDay, linesOf, type StatementCharge, type StatementDay } from "@/lib/accounts";
import { round2 } from "@/lib/money";
import { currencyBalances, type CurrencyBalance } from "@/lib/currency-balances";
import { readAccountBalances } from "@/lib/account-balances-read";
import { legacyLimitCurrencies, limitCurrencyOf } from "@/lib/account-limit-currency";

// Customer accounts, read with the secret key: the table has no policy at all,
// so nothing reaches one except through a route that has checked who is asking.

export interface AccountRow {
  id: string;
  restaurant_id: string;
  name: string;
  email: string | null;
  code: string;
  credit_limit: number;
  /** The currency the ceiling was approved in; null on a legacy ceiling nobody confirmed. */
  credit_currency: string | null;
  status: "open" | "closed";
  opened_by: string;
  opened_at: string;
  closed_at: string | null;
  checkout_until: string | null;
  payingOnline?: boolean;
}

const ACCOUNT_COLUMNS =
  "id, restaurant_id, name, email, code, credit_limit, credit_currency, status, opened_by, opened_at, closed_at, checkout_until";

/** An account and what it owes, as the staff list shows it. */
export interface AccountSummary extends AccountRow {
  owed: number;
  currency?: string | null;
  balances?: CurrencyBalance[];
  lastChargeAt: string | null;
  /** The ceiling's currency by the database's rule; null = no charge allowed until a manager sets the limit. */
  limitCurrency: string | null;
}


/** A read that failed throws: "no accounts" and "could not look" are not one answer. */
function unwrap<T>(res: { data: T | null; error: { message: string } | null }, what: string): T | null {
  if (res.error) throw new Error(`Could not read ${what}: ${res.error.message}`);
  return res.data;
}

/** Every account of a restaurant with its balance, open ones first. */
export async function listAccounts(restaurantId: string): Promise<AccountSummary[]> {
  const db = createAdminClient();
  // Every row: an account's balance summed from the first thousand unpaid
  // orders is a balance that stops growing while the customer keeps eating.
  const [accounts, owed] = await Promise.all([
    everyRow<AccountRow>((a, b) => db.from("customer_accounts").select(ACCOUNT_COLUMNS).eq("restaurant_id", restaurantId)
      .order("status").order("name").order("id").range(a, b), "the accounts"),
    readAccountBalances(db, restaurantId),
  ]);
  const [unresolved, legacy] = await Promise.all([
    unresolvedAccounts(restaurantId, accounts.map(a => a.id)),
    legacyLimitCurrencies(db, restaurantId, accounts.filter(a => !a.credit_currency).map(a => a.id)),
  ]);
  return accounts.map(a => {
    const balances = owed.get(a.id)?.balances ?? [];
    return {
      ...a,
      payingOnline: unresolved.has(a.id),
      credit_limit: Number(a.credit_limit),
      owed: balances.length === 1 ? balances[0].amount : 0,
      currency: balances.length === 1 ? balances[0].currency : null,
      balances,
      lastChargeAt: owed.get(a.id)?.last ?? null,
      limitCurrency: limitCurrencyOf(a.credit_currency, legacy, a.id),
    };
  });
}

/** One account of a restaurant, or null. */
export async function accountById(restaurantId: string, id: string): Promise<AccountRow | null> {
  const res = await createAdminClient().from("customer_accounts").select(ACCOUNT_COLUMNS)
    .eq("restaurant_id", restaurantId).eq("id", id).maybeSingle();
  return unwrap(res, "the account") as AccountRow | null;
}

/** The account a statement's code belongs to, or null. */
export async function accountByCode(code: string): Promise<AccountRow | null> {
  const res = await createAdminClient().from("customer_accounts").select(ACCOUNT_COLUMNS)
    .eq("code", code).maybeSingle();
  return unwrap(res, "the account") as AccountRow | null;
}

export interface StatementPayment {
  currency?: string;
  at: string;
  amount: number;
  tip: number;
  method: "cash" | "card";
}

/** What is owed, day by day, and what was paid before. */
export interface Statement {
  tipBalances?: CurrencyBalance[];
  currency?: string | null;
  balances?: CurrencyBalance[];
  owed: number;
  days: StatementDay[];
  payments: StatementPayment[];
  /** Who charged each order — for the staff's view, never the customer's. */
  chargedBy: Record<string, string | null>;
  /**
   * The unpaid orders behind each currency's balance — what a collection at
   * the till binds itself to. For the staff's view, never the customer's.
   */
  openOrders: Record<string, string[]>;
  returns: { id: string; amount: number; currency: string; status: string; created_at: string }[];
}

interface StatementOrder {
  service_fee?: number;
  tip?: number;
  status: string;
  currency: string;
  id: string;
  items: unknown;
  total: number;
  table_label: string | null;
  created_at: string;
  charged_at: string | null;
  charged_by: string | null;
}

interface StatementSnapshot {
  orders: StatementOrder[];
  payments: {
    amount: number; tip: number; currency: string; method: "cash" | "card"; created_at: string;
  }[];
}

/** An account's statement: its unpaid orders by the restaurant's day, and its payments. */
export async function statementOf(account: AccountRow, timeZone?: string | null | PromiseLike<string | null | undefined>): Promise<Statement> {
  const db = createAdminClient();
  const [snapshotRes, returns, credits, resolvedTimeZone] = await Promise.all([
    db.rpc("account_statement_v1", { p_restaurant: account.restaurant_id, p_account: account.id }),
    everyRow<{ id: string; amount: number; currency: string; status: string; created_at: string }>((a, b) => db
      .from("refund_operations").select("id, amount, currency, status, created_at, order_adjustments!inner(orders!inner(account_id))")
      .eq("restaurant_id", account.restaurant_id).eq("order_adjustments.orders.account_id", account.id)
      .order("id").range(a, b), "the account's returns"),
    readAccountCredits(db, account.restaurant_id, account.id),
    timeZone,
  ]);
  const snapshot = unwrap<StatementSnapshot>(snapshotRes, "the account's statement");
  if (!snapshot) throw new Error("The account statement snapshot is missing");
  const { orders, payments } = snapshot;
  const charges: StatementCharge[] = orders.map(o => ({
    currency: o.currency,
    orderId: o.id,
    creditable: o.status !== "pending_payment" && Number(o.total) > 0,
    at: o.charged_at ?? o.created_at,
    tableLabel: o.table_label,
    lines: linesOf(o.items),
    total: Number(o.total),
  }));
  const balances = currencyBalances(orders.map(o => ({ currency: o.currency, amount: Number(o.total) })));
  return {
    currency: balances.length === 1 ? balances[0].currency : null,
    balances,
    tipBalances: balances.map(b => ({ currency: b.currency, amount: ordersTipBase(orders.filter(o => o.currency === b.currency)) })),
    owed: balances.length > 1 ? 0 : round2(charges.reduce((sum, c) => sum + c.total, 0)),
    days: byDay(await withAccountCredits(db, account.restaurant_id, account.id, charges, credits), resolvedTimeZone ?? DEFAULT_TIME_ZONE),
    payments: payments.map(p => ({ at: p.created_at, amount: Number(p.amount), tip: Number(p.tip), method: p.method, currency: p.currency })),
    returns: returns.map(r => ({ id: r.id, amount: Number(r.amount), currency: r.currency, status: r.status, created_at: r.created_at })),
    chargedBy: Object.fromEntries(orders.map(o => [o.id, o.charged_by])),
    openOrders: Object.fromEntries(balances.map(b => [b.currency, orders.filter(o => o.currency === b.currency).map(o => o.id)])),
  };
}
