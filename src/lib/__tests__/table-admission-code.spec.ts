import { readFileSync } from "node:fs";
import { beforeEach, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import { hashMemberToken } from "@/lib/table-member-cookie";

const state = vi.hoisted(() => ({ actor: null as { restaurantId: string; email: string } | null, rpc: vi.fn(), join: vi.fn(), tableLimit: vi.fn() }));
vi.mock("@/lib/api-guard", () => ({ actingFrontOfHouse: async () => state.actor }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ rpc: state.rpc }) }));
vi.mock("@/lib/rate-limit", () => ({ isRoomLimited: async () => false, isRateLimited: async () => false,
  forTheRoom: (n: number) => n, isTableLimited: state.tableLimit, clientKey: () => "room" }));
vi.mock("@/lib/api-error", () => ({
  apiError: async (error: string, status: number, _unused: unknown, extra?: Record<string, unknown>) =>
    NextResponse.json({ error, ...extra }, { status }),
}));
vi.mock("@/lib/table-membership", () => ({ requestTableMember: state.join }));
vi.mock("@/lib/table-guard", () => ({ tableOf: async () => ({ id: "table" }) }));
vi.mock("@/lib/table-member-requests", () => ({ pendingPhones: async () => [] }));
vi.mock("@/lib/loyalty/pass", () => ({ issueVisitPass: () => "member-pass" }));

const { POST, PUT } = await import("@/app/api/table-membership/route");
const restaurantId = "11111111-1111-1111-1111-111111111111";
const tableId = "22222222-2222-2222-2222-222222222222";
function request(method: string, code?: string) {
  return new NextRequest("https://test/api/table-membership", {
    method, headers: { "content-type": "application/json", ...(code ? { "x-table-admission": "code" } : {}) },
    body: JSON.stringify({ restaurantId, tableId, code }),
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  state.actor = null;
});

it("issues a code only for front-of-house staff of the table's restaurant and stores only its hash", async () => {
  expect((await PUT(request("PUT"))).status).toBe(403);
  state.actor = { restaurantId: tableId, email: "waiter@test" };
  expect((await PUT(request("PUT"))).status).toBe(403);
  expect(state.rpc).not.toHaveBeenCalled();
  state.actor.restaurantId = restaurantId;
  state.rpc.mockResolvedValue({ data: true });
  const response = await PUT(request("PUT"));
  const { code } = await response.json();
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(code).toMatch(/^[0-9A-F]{12}$/);
  expect(state.rpc).toHaveBeenCalledExactlyOnceWith("issue_table_admission_code_v1", {
    p_restaurant: restaurantId, p_table: tableId, p_staff: "waiter@test", p_code_hash: hashMemberToken(code.toLowerCase()),
  });
});

it("allows a code to bypass the waiting queue and refuses a code already used", async () => {
  state.join.mockResolvedValueOnce({ status: "full", sessionId: "s", diner: null })
    .mockResolvedValueOnce({ status: "approved", sessionId: "s", diner: "member", provisional: false })
    .mockResolvedValueOnce({ status: "invalidCode" });
  expect((await POST(request("POST"))).status).toBe(429);
  const code = "123456ABCDEF";
  const joined = await POST(request("POST", code));
  expect(joined.status).toBe(200);
  expect(await joined.json()).toMatchObject({ status: "approved", pass: "member-pass" });
  expect(state.join).toHaveBeenLastCalledWith(restaurantId, tableId, expect.stringMatching(/^[0-9a-f]{64}$/),
    false, true, hashMemberToken(code.toLowerCase()));
  expect((await POST(request("POST", code))).status).toBe(409);
  expect(state.tableLimit).toHaveBeenCalledOnce();
});

it("does not expose a provisional member's pending requests or issue it a shared visit pass", async () => {
  state.join.mockResolvedValue({ status: "approved", sessionId: "s", diner: "member", provisional: true });
  const response = await POST(request("POST"));
  expect(await response.json()).toMatchObject({ provisional: true, pass: "", pending: [] });
});

it("consumes only an unexpired code for the locked sitting, before checking queue capacity", () => {
  const sql = readFileSync("supabase/schema.sql", "utf8").split("create or replace function public.request_table_member_v5(")[1]?.split("$$;")[0] ?? "";
  expect(sql).toMatch(/for update;\s+if p_code_hash is not null then\s+delete from table_admission_codes\s+where session_id = v_session and code_hash = p_code_hash and expires_at > clock_timestamp\(\)/);
  expect(sql.indexOf("delete from table_admission_codes")).toBeLessThan(sql.indexOf(">= 5"));
  expect(sql).toContain("seen_at = excluded.seen_at, auto_approved = false");
});
