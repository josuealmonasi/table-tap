import { NextRequest } from "next/server";
import { hashMemberToken, MEMBER_COOKIE } from "@/lib/table-member-cookie";

export const restaurant = "10000000-0000-4000-8000-000000000001";
export const table = "20000000-0000-4000-8000-000000000001";
export const session = "30000000-0000-4000-8000-000000000001";
export const legacyOrder = "40000000-0000-4000-8000-000000000001";
export const member = "member";
const token = "a".repeat(43);
const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3600000).toISOString();

type Row = Record<string, unknown>;
export const reads: URL[] = [];
export const database = {
  rows: {} as Record<string, Row[]>,
  pageLimit: Infinity,
  unresolved: false,
  fail: "",
};

export function resetDatabase(): void {
  database.pageLimit = Infinity;
  database.unresolved = false;
  database.fail = "";
  reads.length = 0;
  const scope = { restaurant_id: restaurant, table_id: table, session_id: session };
  const order = { ...scope, table_label: "Patio", status: "received", items: [], subtotal: 100,
    total: 100, currency: "MXN", service_fee: 0, tip: 0, diner: member, created_at: hoursAgo(1),
    written_off: false, paid: false, account_id: null };
  database.rows = {
    orders: [
      { ...order, id: "mxn" },
      { ...order, id: "usd", currency: "USD", total: 10, diner: "other", created_at: hoursAgo(0.5) },
      { ...order, id: "own-paid", paid: true },
      { ...order, id: "payer-paid", paid: true, diner: "other" },
      { ...order, id: "unrelated-paid", paid: true, diner: "other" },
      { ...order, id: "old-paid", paid: true, created_at: hoursAgo(9) },
      { ...order, id: "pending", status: "pending_payment" },
      { ...order, id: "written-off", written_off: true },
      { ...order, id: "cancelled", status: "cancelled" },
      { ...order, id: "account", account_id: "customer" },
      { ...order, id: "foreign", restaurant_id: "other-restaurant" },
    ],
    table_sessions: [{ ...scope, id: session, opened_at: hoursAgo(2), closed_at: null,
      opened_by: null, loyalty_card_id: "card" }],
    table_session_members: [{ id: member, session_id: session, status: "approved", auto_approved: false, token_hash: hashMemberToken(token) }],
    bill_splits: [{ ...scope, id: "split", model_version: 2, revision: 3, status: "locked", currency: "MXN", shares: 2,
      amount: 100, proposed_by: member, locked_at: hoursAgo(0.75), order_ids: ["mxn"], food_principal: 100, food_tip_principal: 0 }],
    bill_split_slots: [
      { ...scope, split_id: "split", share_no: 0, amount_cents: 5000, fee_slice_cents: 100, payment_id: "paid-share", reserved_checkout_id: null },
      { ...scope, split_id: "split", share_no: 1, amount_cents: 5000, fee_slice_cents: 100, payment_id: null, reserved_checkout_id: "pending-checkout" },
    ],
    bill_split_claims: [],
    payments: [{ ...scope, order_id: "payer-paid", stripe_payment_intent: "pi_paid" }],
    diner_checkouts: [
      { ...scope, stripe_payment_intent: "pi_paid", split_id: null, payer_member_id: member, status: "paid" },
      { ...scope, split_id: "split", split_revision: 3, payer_member_id: member, status: "open", amount_cents: 5200,
        scope_key: `split2:split:3:${member}:1`, metadata: { split_slots: "[1]", settle_tip: "2" } },
    ],
    loyalty_programs: [{ restaurant_id: restaurant, active: true, goal: 8, reward: "Coffee", steps: null }],
    loyalty_cards: [{ restaurant_id: restaurant, id: "card", goal: 8, steps: null, round_no: 0,
      code: "K7QM3XW9K7P2", email: "diner@example.com" }],
    loyalty_redemptions: [],
  };
}

export function request(path: string, cookie = true): NextRequest {
  const scope = `restaurantId=${restaurant}&tableId=${table}`;
  return new NextRequest(`https://test/api/${path}${path.includes("?") ? "&" : "?"}${scope}`, {
    headers: cookie ? { cookie: `${MEMBER_COOKIE}=${token}` } : {},
  });
}

function matches(row: Row, column: string, filter: string): boolean {
  const value = String(row[column]);
  if (["select", "order", "limit", "offset"].includes(column)) return true;
  if (filter.startsWith("eq.")) return value === filter.slice(3);
  if (filter.startsWith("neq.")) return value !== filter.slice(4);
  if (filter.startsWith("gte.")) return value >= filter.slice(4);
  if (filter === "is.null") return row[column] === null;
  if (filter === "not.is.null") return row[column] !== null;
  if (filter.startsWith("in.(")) return filter.slice(4, -1).split(",").includes(value);
  if (filter.startsWith("ov.{")) return (row[column] as string[] | undefined)?.some(id => filter.slice(4, -1).split(",").includes(id)) ?? false;
  throw new Error(`Unexpected fixture filter ${column}=${filter}`);
}

export async function fixtureFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(input instanceof Request ? input.url : input);
  reads.push(url);
  const resource = url.pathname.split("/").at(-1) ?? "";
  if (resource === database.fail) return Response.json({ message: "Fixture read failed" }, { status: 400 });
  if (resource === "rate_limit_hit") return Response.json(1);
  if (resource === "loyalty_progress") return Response.json(5);
  if (resource === "order_coverage") {
    const args = JSON.parse(String(init?.body));
    if (args.p_restaurant !== restaurant) throw new Error("Unexpected coverage scope");
    return Response.json(args.p_orders.map((id: string) => ({ id, amount: id === "mxn" ? 50 : 0,
      tip: id === "mxn" ? 2 : 0, unresolved: database.unresolved })));
  }
  if (init?.method && init.method !== "GET") throw new Error(`Unexpected write to ${resource}`);
  const params = url.searchParams;
  const rows = database.rows[resource].filter(row => [...params].every(([column, filter]) => matches(row, column, filter)));
  const sort = (params.get("order") ?? "").split(",").filter(Boolean);
  rows.sort((a, b) => {
    for (const term of sort) {
      const [field, direction] = term.split(".");
      const cmp = String(a[field]).localeCompare(String(b[field]));
      if (cmp) return direction === "desc" ? -cmp : cmp;
    }
    return 0;
  });
  const columns = (params.get("select") ?? "").split(",");
  const offset = Number(params.get("offset") ?? 0);
  const cap = params.has("offset") ? database.pageLimit : Infinity;
  const limit = Math.min(Number(params.get("limit") ?? Infinity), cap);
  return Response.json(rows.slice(offset, offset + limit).map(row => Object.fromEntries(columns.map(column => [column, row[column]]))));
}

export function countReads(resource: string, filter?: (query: URLSearchParams) => boolean): number {
  return reads.filter(url => url.pathname.endsWith(`/${resource}`) && (!filter || filter(url.searchParams))).length;
}
