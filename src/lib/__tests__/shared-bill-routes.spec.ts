import { beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { GET as getBill } from "@/app/api/bill/route";
import { GET as getSplit } from "@/app/api/split/route";
import { GET as getTableBill } from "@/app/api/table-bill/route";
import { GET as getAttachment } from "@/app/api/loyalty/attach/route";
import { fetchTableBill } from "@/lib/bill-data";
import { staffSlotSplits } from "@/lib/split-slots-staff";
import { summary } from "@/lib/part-payment";
import { tableOutstanding } from "@/lib/table-outstanding";
import { attachmentAccess, attachmentRow, receiptCard } from "@/lib/loyalty/attachment-server";
import { loyaltyOn } from "@/lib/loyalty/server";
import { cardEmailFor } from "@/lib/loyalty/card-email";
import { getPlan } from "@/lib/plan-server";
import { isRoomLimited } from "@/lib/rate-limit";
import { countReads, database, fixtureFetch, legacyOrder, member, reads, request, resetDatabase, restaurant, session, table } from "./shared-bill-read-fixture";

const actor = vi.hoisted(() => ({ role: null as string | null }));
vi.mock("@/lib/api-guard", () => ({ actingFrontOfHouse: async () => actor.role ? { role: actor.role, restaurantId: restaurant, email: "staff@example.com" } : null }));
vi.mock("@/lib/plan-server", () => ({ getPlan: async () => ({ limits: { allows_loyalty: true } }) }));
vi.mock("@/lib/api-error", () => ({ apiError: async (error: string, status: number) => Response.json({ error }, { status }) }));
vi.mock("@/lib/supabase/admin", async () => {
  const { createClient } = await import("@supabase/supabase-js");
  return { createAdminClient: () => createClient("https://db.test", "test-key", {
    auth: { persistSession: false, autoRefreshToken: false }, global: { fetch: fixtureFetch },
  }) };
});

beforeEach(() => {
  actor.role = null;
  resetDatabase();
});

const combined = (own = "mxn") => request(`bill?sessionId=${session}&splitSessionId=${session}&splitOwn=${own}`);
const splitOnly = (own = "mxn") => request(`split?sessionId=${session}&own=${own}`);
const billReads = () => countReads("orders", q => q.get("select")?.includes("items") ?? false);

it("combines the same diner bill and paid/held split JSON with one membership and bill read", async () => {
  const previousBill = await (await getBill(request(`bill?sessionId=${session}`))).json();
  const previousSplit = await (await getSplit(splitOnly())).json();
  expect(reads).toHaveLength(26);
  expect(countReads("table_session_members")).toBe(2);
  expect(billReads()).toBe(4);
  expect(countReads("order_coverage")).toBe(2);

  reads.length = 0;
  const response = await getBill(combined());
  expect(response.status).toBe(200);
  const body = await response.json();
  expect(body).toEqual({ ...previousBill, splitState: previousSplit });
  expect(body.orders.map((row: { id: string }) => row.id)).toEqual(["mxn", "usd", "own-paid", "payer-paid"]);
  expect(body.splitState).toMatchObject({ diner: member, split: { joined: 1, outstanding: 0,
    slots: [{ paid: true, paying: false }, { paid: false, paying: true }], resumptions: [{ slots: [1], tipCents: 200, amountCents: 5200 }] } });
  expect(reads).toHaveLength(17);
  expect(countReads("table_session_members")).toBe(1);
  expect(billReads()).toBe(2);
  expect(countReads("order_coverage")).toBe(1);
});

it("keeps direct split-only reads and the legacy split's own-order scope", async () => {
  Object.assign(database.rows.bill_splits[0], { model_version: 1 });
  database.rows.orders.push({ ...database.rows.orders[0], id: "late", created_at: new Date().toISOString() });
  database.rows.bill_split_claims = [{ split_id: "split", share_no: 0, diner: member, amount: 50, paid_at: "paid" }];
  const direct = await getSplit(splitOnly("late,usd"));
  expect(direct.status).toBe(200);
  const previous = await direct.json();
  expect(previous).toMatchObject({ diner: member, split: { mine: { paid: true }, ownSince: 100, ownTipBase: 100 } });
  expect(countReads("table_session_members")).toBe(1);
  expect(countReads("order_coverage")).toBe(1);
  expect((await (await getBill(combined("late,usd"))).json()).splitState).toEqual(previous);
});

it.each(["closed", "expired"])("keeps a %s sitting's historical bill access and omits its split", async state => {
  Object.assign(database.rows.table_sessions[0], state === "closed" ? { closed_at: new Date().toISOString() } : { opened_at: "2020-01-01" });
  const previous = await (await getBill(request(`bill?sessionId=${session}`))).json();
  const response = await getBill(combined());
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual(previous);
  expect(previous.orders.some((row: { id: string }) => row.id === "mxn")).toBe(true);
  expect(previous.orders.some((row: { id: string }) => row.id === "usd")).toBe(state === "expired");
  expect((await getSplit(splitOnly())).status).toBe(403);
});

it("keeps a private legacy order payable and grants no split access", async () => {
  Object.assign(database.rows.orders[0], { id: legacyOrder, diner: "legacy-device" });
  const response = await getBill(request(`bill?sessionId=${session}&own=${legacyOrder}&splitSessionId=${session}`, false));
  expect(response.status).toBe(200);
  const body = await response.json();
  expect(body.orders.map((row: { id: string }) => row.id)).toEqual([legacyOrder]);
  expect(body).not.toHaveProperty("splitState");
});

it("returns paid order IDs only to their ordering member or recorded whole-bill payer", async () => {
  const body = await (await getBill(combined())).json();
  expect(body.orders.filter((row: { paid: boolean }) => row.paid).map((row: { id: string }) => row.id)).toEqual(["own-paid", "payer-paid"]);
});

it("keeps the bill available when only the split read fails", async () => {
  database.fail = "bill_split_slots";
  const response = await getBill(combined());
  expect(response.status).toBe(200);
  expect(await response.json()).not.toHaveProperty("splitState");
});

async function previousStaffBill(): Promise<Response> {
  const [orders, outstanding] = await Promise.all([fetchTableBill(restaurant, table, "staff"), tableOutstanding(restaurant, table)]);
  return Response.json({ orders, splits: await staffSlotSplits(restaurant, table, outstanding.orders), outstanding: summary(outstanding) });
}

it("keeps the staff JSON with one unpaid read and one coverage call", async () => {
  actor.role = "waiter";
  const previous = await (await previousStaffBill()).json();
  expect(reads).toHaveLength(8);
  expect(countReads("order_coverage")).toBe(2);
  reads.length = 0;
  const response = await getTableBill(request("table-bill"));
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual(previous);
  expect(reads).toHaveLength(6);
  expect(countReads("order_coverage")).toBe(1);
  expect(countReads("orders", q => q.get("paid") === "eq.true")).toBe(1);
});

it("reads recent paid history separately and keeps it outside staff totals", async () => {
  actor.role = "waiter";
  const body = await (await getTableBill(request("table-bill"))).json();
  expect(body.orders.filter((row: { paid: boolean }) => row.paid).map((row: { id: string }) => row.id)).toEqual(["own-paid", "payer-paid", "unrelated-paid"]);
  expect(body.outstanding.balances.map((balance: { ordered: number }) => balance.ordered)).toEqual([100, 10]);
});

it("keeps per-currency staff totals across pages and uses all debt rows", async () => {
  actor.role = "waiter";
  database.pageLimit = 1;
  const response = await getTableBill(request("table-bill"));
  const body = await response.json();
  expect(body.orders.filter((row: { paid: boolean }) => !row.paid).map((row: { id: string }) => row.id)).toEqual(["mxn", "usd"]);
  expect(body.outstanding).toEqual({ ordered: 0, owed: 0, collected: 0, tips: 0, currency: null, balances: [
    { currency: "MXN", ordered: 100, collected: 50, tips: 2, owed: 50 }, { currency: "USD", ordered: 10, collected: 0, tips: 0, owed: 10 },
  ] });
  expect(countReads("orders", q => q.get("paid") === "eq.false")).toBe(4);
  expect(countReads("order_coverage")).toBe(1);
});

it("refuses unresolved staff payment attribution before exposing collection data", async () => {
  actor.role = "waiter";
  database.unresolved = true;
  const response = await getTableBill(request("table-bill"));
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({ error: "apiErr.attributionRequired" });
  expect(countReads("order_coverage")).toBe(1);
  expect(countReads("bill_splits")).toBe(0);
});

async function previousAttachment(req: NextRequest): Promise<Response> {
  await isRoomLimited(req, "loyalty-attach-read", 120);
  const access = await attachmentAccess(req, Object.fromEntries(req.nextUrl.searchParams));
  if (!access) return Response.json({ error: "apiErr.forbidden" }, { status: 403 });
  const plan = await getPlan(access.restaurantId);
  if (!(await loyaltyOn(access.restaurantId, plan?.limits ?? null))) return Response.json({ enabled: false, card: null });
  const row = await attachmentRow({ ...access, sitting: null });
  const open = row && !row.paid && !row.closed_at && row.status !== "cancelled";
  const card = open && row.loyalty_card_id ? await receiptCard(access.restaurantId, row.loyalty_card_id) : null;
  const email = card && access.staff ? await cardEmailFor(access.restaurantId, card.cardId ?? "", access.fullEmail) : null;
  return Response.json({ enabled: Boolean(open), card: card ? { suffix: card.suffix, progress: card.progress, goal: card.goal, email } : null });
}

it.each([["waiter", "d***@example.com"], ["manager", "diner@example.com"], [null, null]])("keeps %s attachment JSON and email visibility with a fresh sitting and one program read", async (role, email) => {
  actor.role = role;
  const req = role ? request("loyalty/attach") : request(`loyalty/attach?sessionId=${session}`);
  const previous = await (await previousAttachment(req)).json();
  expect(reads).toHaveLength(9);
  expect(countReads("table_sessions")).toBe(2);
  expect(countReads("loyalty_programs")).toBe(2);
  reads.length = 0;
  const response = await getAttachment(req);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual(previous);
  expect(previous).toEqual({ enabled: true, card: { suffix: "CARD", progress: 5, goal: 8, email } });
  expect(reads).toHaveLength(8);
  expect(countReads("table_sessions")).toBe(2);
  expect(countReads("loyalty_programs")).toBe(1);
});

it("keeps a closed sitting forbidden to diners and unavailable to staff", async () => {
  database.rows.table_sessions[0].closed_at = new Date().toISOString();
  expect((await getAttachment(request(`loyalty/attach?sessionId=${session}`))).status).toBe(403);
  actor.role = "waiter";
  for (const req of [request("loyalty/attach"), new NextRequest(`https://test/api/loyalty/attach?sessionId=${session}`)]) {
    expect(await (await getAttachment(req)).json()).toEqual({ enabled: false, card: null });
  }
  expect(countReads("loyalty_cards")).toBe(0);
});
