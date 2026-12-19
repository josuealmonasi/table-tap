import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { verifyCfdiTicketToken } from "@/lib/cfdi-ticket-token";
import { requestReceipt } from "@/lib/receipt-request";

// 2026-12-01: a diner paid online, typed their email in "¿Quieres tu recibo?"
// and read "No encontrado". Stripe sends them back before its webhook marks
// the order paid, and the receipt read answered that window with 404.
const id = "00000000-0000-4000-8000-000000000001";
const state = vi.hoisted(() => ({ rows: [] as Record<string, unknown>[], staff: true as boolean, mail: vi.fn(),
  roomLimit: vi.fn<(...args: unknown[]) => Promise<boolean>>(async () => false),
  tableLimit: vi.fn<(...args: unknown[]) => Promise<boolean>>(async () => false),
  resendLimit: vi.fn<(...args: unknown[]) => Promise<boolean>>(async () => false) }));
vi.mock("@/lib/api-guard", () => ({ actingStaff: async () => state.staff ? { restaurantId: state.rows[0]?.restaurant_id } : null }));
vi.mock("@/lib/table-membership", () => ({ tableMember: async () => null }));
vi.mock("@/lib/i18n/server", () => ({ getLocale: async () => "en" }));
vi.mock("@/lib/rate-limit", () => ({ isRoomLimited: state.roomLimit, isTableLimited: state.tableLimit, isRateLimited: state.resendLimit }));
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
const post = (body: object, query = "") => POST(new NextRequest(`http://localhost/api/receipt${query}`, { method: "POST", body: JSON.stringify(body) }));
beforeEach(() => { vi.clearAllMocks(); state.rows = [order()]; state.staff = true; state.mail.mockReset().mockResolvedValue({ sent: true }); });
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.useRealTimers(); });

it("emails and prints the receipt of an order paid online", async () => {
  expect((await post({ orderIds: [id], email: "diner@example.com" })).status).toBe(200);
  expect(state.mail).toHaveBeenCalledOnce();
  const printed = await post({ orderIds: [id], delivery: "print" });
  expect(printed.status).toBe(200);
  expect(typeof (await printed.json()).html).toBe("string");
});

it.each(["roomLimit", "tableLimit", "resendLimit"] as const)("refuses email only if %s cannot count", async counter => {
  const onError = async (...args: unknown[]) => args.at(-1) === "refuse";
  state[counter].mockImplementationOnce(onError);
  expect((await post({ orderIds: [id], email: "diner@example.com" })).status).toBe(429);
  state[counter].mockImplementationOnce(onError);
  expect((await post({ orderIds: [id], delivery: "print" })).status).toBe(200);
  expect(state.mail).not.toHaveBeenCalled();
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

it("uses a separate room limit for authorized status reads, without building or sending a receipt", async () => {
  state.rows = [order({ paid: false, status: "pending_payment" })];
  expect((await post({ orderIds: [id] }, "?status=1")).status).toBe(409);
  state.rows = [order()];
  const ready = await post({ orderIds: [id], email: "diner@example.com", delivery: "print" }, "?status=1");
  expect(await ready.json()).toEqual({ ok: true });
  state.staff = false;
  expect((await post({ orderIds: [id] }, "?status=1")).status).toBe(403);
  expect(state.roomLimit.mock.calls.map(call => call.slice(1))).toEqual(Array(3).fill(["receipt-status", 50, 60, "allow"]));
  expect(state.tableLimit).not.toHaveBeenCalled();
  expect(state.resendLimit).not.toHaveBeenCalled();
  expect(state.mail).not.toHaveBeenCalled();
});

it("offers a private signed invoice link only for an authorized, settled receipt", async () => {
  vi.stubEnv("SUPABASE_SECRET_KEY", "ticket-test");
  const restaurantId = "00000000-0000-4000-8000-000000000002";
  state.rows = [order({ restaurant_id: restaurantId, paid: false, status: "pending_payment" })];
  const body = { orderIds: [id] };
  const query = "?factura=1";
  expect((await post(body, query)).status).toBe(409);
  state.rows = [order({ restaurant_id: restaurantId })];
  const result = await post(body, query);
  expect(result.headers.get("cache-control")).toBe("private, no-store");
  const url = new URL((await result.json()).facturaUrl, "http://localhost");
  expect(url.pathname).toBe(`/r/${restaurantId}/factura`);
  expect(verifyCfdiTicketToken(url.searchParams.get("t"))).toEqual({ restaurantId, orderIds: [id] });
  state.staff = false;
  expect((await post(body, query)).status).toBe(403);
  expect(state.mail).not.toHaveBeenCalled();
});

it("backs off status polls and stops as soon as it can deliver the receipt", async () => {
  const answers = [409, 409, 409, 200, 200];
  const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => {
    const status = answers.shift()!;
    return Response.json(status === 409 ? { settling: true, error: "Confirming" } : { ok: true }, { status });
  });
  vi.stubGlobal("fetch", fetchMock);
  const onSettling = vi.fn();
  const sleep = vi.fn<(ms: number) => Promise<void>>(async () => {});
  const delivery = { orderIds: [id], email: "diner@example.com" };
  const answer = await requestReceipt(delivery, { onSettling, sleep });
  expect(answer).toMatchObject({ ok: true, status: 200, stillSettling: false });
  expect(fetchMock.mock.calls.map(([url, init]) => [url, JSON.parse(init.body as string)])).toEqual([
    ["/api/receipt", delivery],
    ...Array.from({ length: 3 }, () => ["/api/receipt?status=1", { orderIds: [id] }]),
    ["/api/receipt", delivery],
  ]);
  expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([2000, 4000, 8000]);
  expect(onSettling).toHaveBeenCalledOnce();
});

it("gives up politely when the payment is still unconfirmed, and passes other refusals straight through", async () => {
  vi.useFakeTimers();
  const settling = vi.fn(async () => Response.json({ settling: true, error: "Confirming" }, { status: 409 }));
  vi.stubGlobal("fetch", settling);
  const waited = requestReceipt({ orderIds: [id] });
  await vi.advanceTimersByTimeAsync(60_000);
  expect(await waited).toMatchObject({ ok: false, stillSettling: true });
  expect(settling).toHaveBeenCalledTimes(9);
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: "No" }, { status: 404 })));
  expect(await requestReceipt({}, { sleep: async () => {} })).toMatchObject({ ok: false, status: 404, stillSettling: false });
});

// 2026-12-02 review: a 429 from the status read's room limit ended the wait and
// came back as the receipt answer, so the diner read "too many requests".
it("keeps waiting through a refused status read and never returns it as the receipt answer", async () => {
  const answers = [409, 429, 503, 409, 200, 200];
  const fetchMock = vi.fn(async () => {
    const status = answers.shift()!;
    const body = status === 409 ? { settling: true, error: "Confirming" } : status === 200 ? { ok: true } : { error: "Slow down" };
    return Response.json(body, { status });
  });
  vi.stubGlobal("fetch", fetchMock);
  const answer = await requestReceipt({ orderIds: [id] }, { sleep: async () => {} });
  expect(answer).toMatchObject({ ok: true, status: 200 });
  expect(fetchMock).toHaveBeenCalledTimes(6);

  vi.useFakeTimers();
  const limited = vi.fn(async () => limited.mock.calls.length === 1
    ? Response.json({ settling: true, error: "Confirming" }, { status: 409 })
    : Response.json({ error: "Slow down" }, { status: 429 }));
  vi.stubGlobal("fetch", limited);
  const waited = requestReceipt({ orderIds: [id] });
  await vi.advanceTimersByTimeAsync(60_000);
  expect(await waited).toMatchObject({ ok: false, status: 409, stillSettling: true });
  expect(limited).toHaveBeenCalledTimes(9);
});
