import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { hashMemberToken, MEMBER_COOKIE, newMemberToken } from "@/lib/table-member-cookie";

const s = vi.hoisted(() => ({
  role: "waiter" as string | null, answers: {} as Record<string, unknown>, calls: [] as [string, Record<string, unknown>][],
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { phone_seconds: 90 }, error: null }) }) }) }), rpc: async (name: string, args: Record<string, unknown>) => {
  s.calls.push([name, args]);
  const data = s.answers[name];
  return data instanceof Error ? { data: null, error: { message: data.message } } : { data: data ?? null, error: null };
} }) }));
vi.mock("@/lib/rate-limit", () => ({ isRateLimited: async () => false, clientKey: () => "phone", forTheRoom: (n: number) => n }));
vi.mock("@/lib/page-origin", () => ({ pageOrigin: async () => "https://tabletap.test" }));
vi.mock("@/lib/api-error", () => ({ apiError: async (key: string, status: number) => Response.json({ key }, { status }) }));
const actor = () => s.role ? { restaurantId: R, role: s.role, email: "ana@example.invalid" } : null;
vi.mock("@/lib/api-guard", () => ({ actingStaff: async () => actor(), actingFrontOfHouse: async () => s.role === "kitchen" ? null : actor() }));

const R = "11111111-1111-4111-8111-111111111111";
const E = "22222222-2222-4222-8222-222222222222";
const T = "33333333-3333-4333-8333-333333333333";
const KEY = "a".repeat(32);
const phone = await import("@/app/api/waitlist/route");
const board = await import("@/app/api/waitlist/board/route");

const ask = (method: string, body?: unknown, headers: Record<string, string> = {}, query = "") =>
  new NextRequest(`https://tabletap.test/api/waitlist${query}`, {
    method, headers: { "content-type": "application/json", ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const called = (name: string) => s.calls.filter(([n]) => n === name).map(([, args]) => args);
const waiting = { status: "waiting", name: "Ana", party: 2, ahead: 1, table_id: null, table_label: null };

beforeEach(() => {
  s.role = "waiter";
  s.calls = [];
  s.answers = { waitlist_open_v1: true, join_waitlist_v1: { outcome: "joined", id: E }, read_waitlist_phone_v1: waiting,
    waitlist_board_v1: { entries: [], tables: [] }, waitlist_key_v1: { mode: "rotating", key: KEY, expires_at: "2026-12-28T20:05:00Z" },
    place_waitlist_v1: "ok", close_waitlist_v1: true };
});

describe("a phone at the door", () => {
  it("joins with its QR's key and keeps a credential only the server can read", async () => {
    const res = await phone.POST(ask("POST", { restaurantId: R, name: " Ana ", party: 2, key: KEY }));
    expect(res.status).toBe(200);
    const cookie = res.cookies.get(MEMBER_COOKIE)!;
    expect(cookie.httpOnly).toBe(true);
    expect(called("join_waitlist_v1")).toEqual([{ p_restaurant: R, p_hash: hashMemberToken(cookie.value), p_name: "Ana", p_party: 2, p_key: KEY, p_staff: null }]);
    expect(await res.json()).toEqual({ open: true, place: { status: "waiting", name: "Ana", party: 2, ahead: 1, tableLabel: null, tableUrl: null } });
  });
  it.each([["closed", "apiErr.waitlistClosed"], ["key", "apiErr.waitlistKey"], ["full", "apiErr.waitlistFull"]])("says why it could not join: %s", async (outcome, key) => {
    s.answers.join_waitlist_v1 = { outcome };
    const res = await phone.POST(ask("POST", { restaurantId: R, name: "Ana", party: 2, key: KEY }));
    expect([res.status, (await res.json()).key]).toEqual([409, key]);
  });
  it("refuses a form from another site, and a key that is not one", async () => {
    expect((await phone.POST(ask("POST", { restaurantId: R, name: "Ana", party: 2, key: KEY }, { "content-type": "text/plain" }))).status).toBe(400);
    await phone.POST(ask("POST", { restaurantId: R, name: "Ana", party: 2, key: "' or true --" }));
    expect(called("join_waitlist_v1")).toMatchObject([{ p_key: null }]);
  });
  it("answers only about the phone that asks, and gives the table once seated", async () => {
    expect(await (await phone.GET(ask("GET", undefined, {}, `?restaurantId=${R}`))).json()).toEqual({ open: true, place: null, everySeconds: 90 });
    expect(called("read_waitlist_phone_v1")).toEqual([]);
    const token = newMemberToken();
    const mine = { cookie: `${MEMBER_COOKIE}=${token}` };
    s.answers.read_waitlist_phone_v1 = { ...waiting, status: "called", table_id: T, table_label: "4" };
    expect((await (await phone.GET(ask("GET", undefined, mine, `?restaurantId=${R}`))).json()).place).toMatchObject({ tableLabel: "4", tableUrl: null });
    s.answers.read_waitlist_phone_v1 = { ...waiting, status: "seated", table_id: T, table_label: "4" };
    expect((await (await phone.GET(ask("GET", undefined, mine, `?restaurantId=${R}`))).json()).place.tableUrl).toBe(`/r/${R}/t/${T}`);
    expect(called("read_waitlist_phone_v1")[0]).toEqual({ p_restaurant: R, p_hash: hashMemberToken(token) });
  });
  it("says it could not read, never that the phone has no place", async () => {
    s.answers.waitlist_open_v1 = new Error("offline");
    expect((await phone.GET(ask("GET", undefined, {}, `?restaurantId=${R}`))).status).toBe(503);
  });
  it("leaves by its own credential and no other way", async () => {
    expect((await phone.DELETE(ask("DELETE", { restaurantId: R, entryId: E }))).status).toBe(400);
    const token = newMemberToken();
    expect((await phone.DELETE(ask("DELETE", { restaurantId: R }, { cookie: `${MEMBER_COOKIE}=${token}` }))).status).toBe(200);
    expect(called("close_waitlist_v1")).toEqual([{ p_restaurant: R, p_hash: hashMemberToken(token), p_entry: null, p_outcome: "left", p_staff: null }]);
  });
});

describe("the staff side", () => {
  it("gives the kitchen the QR and nobody's name", async () => {
    s.role = "kitchen";
    const data = await (await board.GET()).json();
    expect(data.board).toBeNull();
    expect(data.qr.url).toBe(`https://tabletap.test/r/${R}/waitlist?k=${KEY}`);
    expect(called("waitlist_board_v1")).toEqual([]);
    for (const act of [board.POST, board.PATCH, board.DELETE]) expect((await act(ask("POST", {}))).status).toBe(403);
  });
  it("places a group in the actor's own restaurant, signed by the actor", async () => {
    expect((await board.PATCH(ask("PATCH", { entryId: E, tableId: T, seat: true, restaurantId: "other" }))).status).toBe(200);
    expect(called("place_waitlist_v1")).toEqual([{ p_restaurant: R, p_entry: E, p_table: T, p_seat: true, p_staff: "ana@example.invalid" }]);
  });
  it.each([["table", "apiErr.tableNotFound"], ["gone", "apiErr.waitlistGone"], ["held", "apiErr.waitlistHeld"], ["busy", "apiErr.waitlistBusy"]])("names the refusal: %s", async (outcome, key) => {
    s.answers.place_waitlist_v1 = outcome;
    const res = await board.PATCH(ask("PATCH", { entryId: E, tableId: T, seat: false }));
    expect([res.status, (await res.json()).key]).toEqual([409, key]);
  });
  it("takes a group off only for a reason it knows, and not twice", async () => {
    expect((await board.DELETE(ask("DELETE", { entryId: E, outcome: "left" }))).status).toBe(400);
    s.answers.close_waitlist_v1 = false;
    expect((await board.DELETE(ask("DELETE", { entryId: E, outcome: "no_show" }))).status).toBe(409);
  });
});
