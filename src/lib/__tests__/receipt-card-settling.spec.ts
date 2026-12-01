import { beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { requestReceipt } from "@/lib/receipt-request";

// 2026-12-01: a diner paid online, typed their email in "¿Quieres tu recibo?"
// and read "No encontrado". Stripe sends them back before its webhook marks
// the order paid, and the receipt read answered that window with 404.
const id = "00000000-0000-4000-8000-000000000001";
const state = vi.hoisted(() => ({ rows: [] as Record<string, unknown>[], staff: true as boolean, mail: vi.fn() }));
vi.mock("@/lib/api-guard", () => ({ actingStaff: async () => state.staff ? { restaurantId: "r" } : null }));
vi.mock("@/lib/table-membership", () => ({ tableMember: async () => null }));
vi.mock("@/lib/i18n/server", () => ({ getLocale: async () => "en" }));
vi.mock("@/lib/rate-limit", () => ({ isRoomLimited: async () => false, isTableLimited: async () => false, isRateLimited: async () => false }));
vi.mock("@/lib/mail", () => ({ mailConfigured: () => true, sendMail: state.mail }));
vi.mock("@/lib/api-error", () => ({ apiError: async (error: string, status: number, _vars?: unknown, extra?: object) => Response.json({ ...extra, error }, { status }) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ from: (table: string) => {
  const q = { select: () => q, in: () => q, eq: () => q, update: () => q, order: () => q, range: () => q,
    single: async () => ({ data: { name: "Bistro", timezone: "America/Mexico_City" } }) };
  Object.assign(q, { then: (resolve: (value: unknown) => unknown) => Promise.resolve({ data: table === "orders" ? state.rows : [], error: null }).then(resolve) });
  return q;
} }) }));
import { POST } from "@/app/api/receipt/route";

const order = (extra: object = {}) => ({ id, restaurant_id: "r", table_id: "table", session_id: "s", diner: "m",
  items: [{ itemId: "dish", name: "Dish", price: 115.5, qty: 1, mods: {} }], subtotal: 115.5, discount: 0, service_fee: 0, tip: 0,
  total: 115.5, currency: "MXN", paid: true, status: "received", created_at: "2026-12-01T12:00:00Z", ...extra });
const post = (body: object) => POST(new NextRequest("http://localhost/api/receipt", { method: "POST", body: JSON.stringify(body) }));
beforeEach(() => { state.rows = [order()]; state.staff = true; state.mail.mockReset().mockResolvedValue({ sent: true }); });

it("emails and prints the receipt of an order paid online", async () => {
  expect((await post({ orderIds: [id], email: "diner@example.com" })).status).toBe(200);
  expect(state.mail).toHaveBeenCalledOnce();
  const printed = await post({ orderIds: [id], delivery: "print" });
  expect(printed.status).toBe(200);
  expect(typeof (await printed.json()).html).toBe("string");
});

it("answers a card payment Stripe has not confirmed yet as 'confirming', never 'not found'", async () => {
  state.rows = [order({ paid: false, status: "pending_payment" })];
  for (const body of [{ orderIds: [id], email: "diner@example.com" }, { orderIds: [id], delivery: "print" }]) {
    const res = await post(body);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ settling: true, error: "receipt.confirming" });
  }
  expect(state.mail).not.toHaveBeenCalled();
});

it("still refuses a pay-later order nobody has paid, and says nothing to a caller who may not read it", async () => {
  state.rows = [order({ paid: false, status: "received" })];
  expect((await post({ orderIds: [id], email: "diner@example.com" })).status).toBe(404);
  state.rows = [order({ paid: false, status: "pending_payment" })];
  state.staff = false;
  expect((await post({ orderIds: [id], email: "diner@example.com" })).status).toBe(403);
  expect(state.mail).not.toHaveBeenCalled();
});

it("the dialog waits out the webhook and sends once the order is paid", async () => {
  const answers = [409, 409, 200];
  const fetchMock = vi.fn(async () => {
    const status = answers.shift()!;
    return Response.json(status === 409 ? { settling: true, error: "Confirming" } : { ok: true }, { status });
  });
  vi.stubGlobal("fetch", fetchMock);
  const onSettling = vi.fn();
  const answer = await requestReceipt({ orderIds: [id], email: "diner@example.com" }, { onSettling, sleep: async () => {} });
  vi.unstubAllGlobals();
  expect(answer).toMatchObject({ ok: true, status: 200, stillSettling: false });
  expect(fetchMock).toHaveBeenCalledTimes(3);
  expect(onSettling).toHaveBeenCalledOnce();
});

it("gives up politely when the payment is still unconfirmed, and passes other refusals straight through", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ settling: true, error: "Confirming" }, { status: 409 })));
  const waited = await requestReceipt({}, { waitMs: 5, retryMs: 2, sleep: async () => {} });
  expect(waited).toMatchObject({ ok: false, stillSettling: true });
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: "No" }, { status: 404 })));
  expect(await requestReceipt({}, { sleep: async () => {} })).toMatchObject({ ok: false, status: 404, stillSettling: false });
  vi.unstubAllGlobals();
});
