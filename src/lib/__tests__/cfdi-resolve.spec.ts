import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/facturas/resolve/route";
import { signCfdiTicketToken } from "@/lib/cfdi-ticket-token";
import { en } from "@/lib/i18n/en";
import { orderCode } from "@/lib/order-code";

const { from, rpc } = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ from, rpc }) }));
vi.mock("@/lib/i18n/server", () => ({ getLocale: async () => "en" }));

const restaurantId = "aabc0000-0000-4000-8000-000000000000";
const orderIds = ["fabc0000-0000-4000-8000-000000000001", "babc0000-0000-4000-8000-000000000002"];
const ticketToken = () => signCfdiTicketToken({ restaurantId, orderIds });
const request = (body: unknown) => POST(new NextRequest("https://test/api/facturas/resolve", {
  method: "POST", body: JSON.stringify(body),
}));

describe("public CFDI ticket resolution", () => {
  let orders: { id: string; paid: boolean; written_off: boolean; status: string; currency: string;
    total: string; created_at: string; offline_at: string | null }[];
  let reads: Record<string, { data: unknown; error: { message: string } | null }>;
  let filters: unknown[][];
  let month: string | null;

  beforeEach(() => {
    vi.stubEnv("SUPABASE_SECRET_KEY", "cfdi-resolve-test");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-01T05:59:59Z"));
    month = "2026-11-01";
    rpc.mockReset().mockImplementation(async name => ({ data: name === "cfdi_sale_month_v1" ? month : 1, error: null }));
    orders = orderIds.map((id, index) => ({ id, paid: true, written_off: false, status: "completed",
      currency: "MXN", total: index ? "20.20" : "10.11", created_at: "2026-10-15T00:00:00Z", offline_at: null }));
    reads = {
      restaurants: { data: { name: "Test Restaurant", timezone: "America/Mexico_City", owner_id: "private" }, error: null },
      orders: { data: [...orders].reverse(), error: null },
      payment_allocations: { data: [
        { order_id: orderIds[0], payment: { created_at: "2026-10-31T05:00:00Z" } },
        { order_id: orderIds[0], payment: { created_at: "2026-11-01T06:00:00Z" } },
      ], error: null },
      payments: { data: [
        { order_id: orderIds[0], created_at: "2026-12-01T06:00:00Z" },
        { order_id: orderIds[1], created_at: "2026-11-15T06:00:00Z" },
      ], error: null },
    };
    filters = [];
    from.mockReset().mockImplementation((table: string) => {
      let offset = 0;
      const query = {
        select: () => query,
        eq: (column: string, value: unknown) => { filters.push([table, column, value]); return query; },
        in: (column: string, value: unknown) => { filters.push([table, column, value]); return query; },
        order: () => query,
        range: (start: number) => { offset = start; return query; },
        returns: () => query,
        maybeSingle: () => query,
        then: (resolve: (result: unknown) => unknown) => Promise.resolve(offset > 0
          ? { data: [], error: null } : reads[table]).then(resolve),
      };
      return query;
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it("returns only purchase context and closes at midnight in the restaurant's zone", async () => {
    const response = await request({ ticketToken: ticketToken() });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(await response.json()).toEqual({
      restaurantName: "Test Restaurant", folio: orderCode(orderIds[0]), purchaseDate: "2026-11-01",
      total: 30.31, currency: "MXN", intakeOpen: true,
    });
    const ledgerFilters = [
      ["payment_allocations", "restaurant_id", restaurantId], ["payment_allocations", "order_id", orderIds],
      ["payments", "restaurant_id", restaurantId], ["payments", "order_id", orderIds],
    ];
    expect(filters).toEqual([
      ["restaurants", "id", restaurantId], ["orders", "restaurant_id", restaurantId], ["orders", "id", orderIds],
      ...ledgerFilters, ...ledgerFilters,
    ]);
    vi.setSystemTime(new Date("2026-12-01T06:00:00Z"));
    expect(await (await request({ ticketToken: ticketToken() })).json()).toMatchObject({ intakeOpen: false });
    expect(rpc).toHaveBeenCalledWith("cfdi_sale_month_v1", { p_restaurant: restaurantId, p_orders: orderIds, p_zone: "America/Mexico_City" });
  });

  it("stays open where the submission would take it for review", async () => {
    month = null;
    vi.setSystemTime(new Date("2027-02-01T12:00:00Z"));
    expect(await (await request({ ticketToken: ticketToken() })).json()).toMatchObject({ intakeOpen: true });
  });

  it("falls back to direct payment, offline and order times dating the purchase by its earliest order", async () => {
    reads.payment_allocations.data = [];
    reads.payments.data = [{ order_id: orderIds[0], created_at: "2026-11-05T06:00:00Z" }];
    orders[1].offline_at = "2026-11-02T06:00:00Z";
    expect(await (await request({ ticketToken: ticketToken() })).json())
      .toMatchObject({ purchaseDate: "2026-11-02" });
    orders[1].offline_at = null;
    expect(await (await request({ ticketToken: ticketToken() })).json())
      .toMatchObject({ purchaseDate: "2026-10-14" });
  });

  it("never reads purchases for an unsigned ticket or a limited caller", async () => {
    expect((await request({ orderIds })).status).toBe(400);
    expect((await request({ ticketToken: ticketToken() + "x" })).status).toBe(400);
    rpc.mockResolvedValueOnce({ data: 31, error: null });
    expect((await request({ ticketToken: ticketToken() })).status).toBe(429);
    rpc.mockResolvedValueOnce({ data: null, error: { message: "no counter" } });
    expect((await request({ ticketToken: ticketToken() })).status).toBe(429);
    expect(from).not.toHaveBeenCalled();
  });

  it("rejects incomplete matches without returning a partial ticket", async () => {
    reads.orders.data = orders.slice(0, 1);
    const res = await request({ ticketToken: ticketToken() });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: en.apiErr.facturas.notFound });
  });

  it.each([{ paid: false }, { written_off: true }, { status: "cancelled" }, { status: "pending_payment" }, { total: "0.00" }])(
    "returns no purchase context for ineligible orders %o", async change => {
      Object.assign(orders[0], change);
      const res = await request({ ticketToken: ticketToken() });
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({ error: en.apiErr.facturas.notSettled });
    },
  );

  it("reports lookup failure without exposing internal error details", async () => {
    reads.payment_allocations = { data: null, error: { message: "internal payment error" } };
    const res = await request({ ticketToken: ticketToken() });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: en.apiErr.generic });
  });
});
