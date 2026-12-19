import { NextRequest, NextResponse } from "next/server";
import { beforeEach, expect, it, vi } from "vitest";
import { hashMemberToken, MEMBER_COOKIE, newMemberToken } from "@/lib/table-member-cookie";
import { GET } from "../route";

type Row = Record<string, unknown>;
const { from } = vi.hoisted(() => ({ from: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ from }) }));
vi.mock("@/lib/rate-limit", () => ({ clientKey: () => "test", isRateLimited: async () => false }));
vi.mock("@/lib/api-error", () => ({
  apiError: (error: string, status: number) => NextResponse.json({ error }, { status }),
}));

const token = newMemberToken();
const request = () => new NextRequest("https://example.com/api/session?id=sitting", {
  headers: { cookie: `${MEMBER_COOKIE}=${token}` },
});

let rows: Record<string, Row[]>;
let failedTable: string | undefined;
beforeEach(() => {
  failedTable = undefined;
  rows = {
    table_sessions: [{ id: "sitting", table_id: "table", closed_at: null }],
    table_session_members: [{ id: "member", session_id: "sitting", token_hash: hashMemberToken(token), status: "approved" }],
    orders: [{ id: "order", session_id: "sitting", total: 100, status: "received", paid: false }],
    restaurant_tables: [{ id: "table", label: "1" }],
  };
  from.mockReset().mockImplementation((table: string) => {
    let matching = rows[table];
    const error = failedTable === table ? { message: "offline" } : null;
    const query = {
      select: () => query,
      eq: (column: string, value: unknown) => {
        matching = matching.filter(row => row[column] === value);
        return query;
      },
      maybeSingle: async () => ({ data: matching[0] ?? null, error }),
      then: (resolve: (result: { data: Row[]; error: typeof error }) => void) => resolve({ data: matching, error }),
    };
    return query;
  });
});

it("returns the approved member's unpaid amount with one sitting read", async () => {
  const response = await GET(request());
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ open: true, tableId: "table", tableLabel: "1", owed: 100 });
  expect(from.mock.calls.flat()).toEqual(["table_sessions", "table_session_members", "orders", "restaurant_tables"]);
});

it.each([
  { status: "pending" }, { status: "rejected" }, { auto_approved: true },
  { session_id: "earlier" }, { token_hash: hashMemberToken(newMemberToken()) },
])("refuses a phone without approval for the sitting (%j)", async memberFields => {
  Object.assign(rows.table_session_members[0], memberFields);
  const response = await GET(request());
  expect(response.status).toBe(403);
  expect(from.mock.calls.flat()).toEqual(["table_sessions", "table_session_members"]);
});

it("checks approval before reporting that a sitting is closed", async () => {
  rows.table_sessions[0].closed_at = "2026-12-04T12:00:00Z";
  const response = await GET(request());
  expect(await response.json()).toEqual({ open: false });
  rows.table_session_members[0].status = "pending";
  expect((await GET(request())).status).toBe(403);
});

it.each([
  ["table_sessions", 500], ["table_session_members", 403], ["orders", 500],
] as const)("fails closed when reading %s fails", async (table, status) => {
  failedTable = table;
  expect((await GET(request())).status).toBe(status);
});
