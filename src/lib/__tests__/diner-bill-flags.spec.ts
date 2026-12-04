import { NextRequest } from "next/server";
import { beforeEach, expect, it, vi } from "vitest";
import { GET } from "@/app/api/bill/route";
import { fetchTableBill } from "@/lib/bill-data";
import { ownBillAccess } from "@/lib/legacy-bill-access";
import { splitInProgress } from "@/lib/split-service";
import { tableParty } from "@/lib/table-party-server";
import { staffOpenedBill } from "@/lib/table-session";

vi.mock("@/lib/api-error", () => ({
  apiError: async (error: string, status: number) => Response.json({ error }, { status }),
}));
vi.mock("@/lib/rate-limit", () => ({
  isRateLimited: async () => false, clientKey: () => "test", forTheRoom: (limit: number) => limit,
}));
vi.mock("@/lib/legacy-bill-access", () => ({ ownBillAccess: vi.fn() }));
vi.mock("@/lib/bill-data", () => ({ fetchTableBill: vi.fn() }));
vi.mock("@/lib/supabase/admin", async () => {
  const { createClient } = await import("@supabase/supabase-js");
  return {
    createAdminClient: () => createClient("https://db.test", "test-key", {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch: fixtureFetch },
    }),
  };
});

const member = { id: "alice", sessionId: "sitting", restaurantId: "restaurant", tableId: "table", closed: false };
const req = new NextRequest("https://test/api/bill?restaurantId=restaurant&tableId=table");
const unpaid = {
  session_id: "sitting", restaurant_id: "restaurant", table_id: "table", paid: false,
  account_id: null, written_off: false, status: "received", diner: "alice",
};
const qualifyingOrders = [unpaid, unpaid, { ...unpaid, diner: "bob" }, { ...unpaid, diner: null }, { ...unpaid, diner: null }];
const excludedOrders = [
  { restaurant_id: "another-restaurant" }, { table_id: "another-table" }, { session_id: "another-sitting" },
  { paid: true }, { account_id: "account" }, { written_off: true }, { status: "pending_payment" }, { status: "cancelled" },
].map((change, index) => ({ ...unpaid, ...change, diner: `excluded-${index}` }));

type FixtureRow = Record<string, string | boolean | null>;
let fixtures: Record<string, FixtureRow[]>;
let unreadable: string | undefined;
const reads: URL[] = [];

async function fixtureFetch(input: RequestInfo | URL): Promise<Response> {
  const url = new URL(input instanceof Request ? input.url : input);
  reads.push(url);
  const table = url.pathname.split("/").at(-1) ?? "";
  if (table === unreadable) return Response.json({ message: "fixture read failed" }, { status: 400 });
  const columns = (url.searchParams.get("select") ?? "").split(",");
  const limit = Number(url.searchParams.get("limit") ?? Infinity);
  const rows = fixtures[table].filter(row => [...url.searchParams].every(([column, filter]) => {
    if (column === "select" || column === "limit") return true;
    const value = String(row[column]);
    if (filter.startsWith("eq.")) return value === filter.slice(3);
    if (filter.startsWith("neq.")) return value !== filter.slice(4);
    if (filter === "is.null") return row[column] === null;
    if (filter === "not.is.null") return row[column] !== null;
    if (filter.startsWith("in.(")) return filter.slice(4, -1).split(",").includes(value);
    throw new Error(`Unexpected filter ${filter}`);
  }));
  return Response.json(rows.slice(0, limit).map(row => Object.fromEntries(columns.map(column => [column, row[column]]))));
}

beforeEach(() => {
  vi.resetAllMocks();
  reads.length = 0;
  unreadable = undefined;
  vi.mocked(ownBillAccess).mockResolvedValue(member);
  vi.mocked(fetchTableBill).mockResolvedValue([]);
  fixtures = {
    orders: [...qualifyingOrders, ...excludedOrders],
    table_sessions: [
      { restaurant_id: "restaurant", id: "sitting", opened_by: "waiter" },
      { restaurant_id: "restaurant", id: "another-sitting", opened_by: "waiter" },
      { restaurant_id: "another-restaurant", id: "sitting", opened_by: "waiter" },
    ],
    bill_splits: [
      { restaurant_id: "restaurant", session_id: "sitting", status: "locked" },
      { restaurant_id: "restaurant", session_id: "another-sitting", status: "locked" },
      { restaurant_id: "another-restaurant", session_id: "sitting", status: "locked" },
    ],
  };
});

it.each([
  { staffBill: true, dividing: false },
  { staffBill: false, dividing: true },
  { staffBill: false, dividing: false },
])("keeps staffBill=$staffBill, dividing=$dividing and party=3 on one order read", async ({ staffBill, dividing }) => {
  if (!staffBill) fixtures.table_sessions[0].opened_by = null;
  if (!dividing) fixtures.bill_splits[0].status = "proposed";

  const response = await GET(req);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ orders: [], staffBill, dividing, party: 3 });
  const orderReads = reads.filter(url => url.pathname.endsWith("/orders"));
  expect(orderReads).toHaveLength(1);
  expect(orderReads[0].searchParams.get("select")).toBe("session_id,diner");

  const scope = ["restaurant", "table", "sitting"] as const;
  await expect(staffOpenedBill(...scope)).resolves.toBe(staffBill);
  await expect(splitInProgress(...scope)).resolves.toBe(dividing);
  await expect(tableParty(...scope)).resolves.toBe(3);
});

it("keeps a zero party count for legacy access while still checking both payment flags", async () => {
  vi.mocked(ownBillAccess).mockResolvedValue({ ...member, closed: true, legacyOrderIds: ["own-order"] });
  const response = await GET(req);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ orders: [], staffBill: true, dividing: true, party: 0 });
  expect(reads.filter(url => url.pathname.endsWith("/orders"))).toHaveLength(1);
});

it("skips the staff and split lookups when the sitting has no unpaid orders", async () => {
  fixtures.orders = excludedOrders;
  const response = await GET(req);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ orders: [], staffBill: false, dividing: false, party: 0 });
  expect(reads.map(url => url.pathname)).toEqual(["/rest/v1/orders"]);
});

it.each(["orders", "table_sessions", "bill_splits"])("fails closed when %s cannot be read", async table => {
  unreadable = table;
  const response = await GET(req);
  expect(response.status).toBe(500);
  expect(await response.json()).toEqual({ error: "apiErr.ordersLoad" });
  if (table === "orders") expect(reads.map(url => url.pathname)).toEqual(["/rest/v1/orders"]);
});

it("does not read flags without bill access", async () => {
  vi.mocked(ownBillAccess).mockResolvedValue(null);
  const response = await GET(req);
  expect(response.status).toBe(403);
  expect(reads).toEqual([]);
  expect(fetchTableBill).not.toHaveBeenCalled();
});
