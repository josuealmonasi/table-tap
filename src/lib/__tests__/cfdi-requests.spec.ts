import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/facturas/requests/route";
import { signCfdiTicketToken } from "@/lib/cfdi-ticket-token";
import { en } from "@/lib/i18n/en";
import { es } from "@/lib/i18n/es";

const { rpc, getLocale, intake } = vi.hoisted(() => ({ rpc: vi.fn(), getLocale: vi.fn(),
  intake: { data: { name: "Test", factura_requests_enabled: true, factura_contact: null }, error: null as object | null } }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ rpc, from: () => {
  const query = { select: () => query, eq: () => query, maybeSingle: async () => intake };
  return query;
} }) }));
vi.mock("@/lib/i18n/server", () => ({ getLocale }));

const restaurantId = "aabc0000-0000-4000-8000-000000000000";
const orderIds = ["babc0000-0000-4000-8000-000000000001"];
const fields = { restaurantId, rfc: " xaxx010101000 ", legalName: " Test Company ",
  fiscalCp: "01234", regimen: "616", uso: "S01", locale: "en" };
const manual = { ...fields, source: "manual", folio: " ABC-123 ", purchaseDate: "2024-02-29", amount: 12.34, currency: "MXN" };
const ticket = () => ({ ...fields, source: "ticket", ticketToken: signCfdiTicketToken({ restaurantId, orderIds }) });
const request = (body: unknown, address = "192.0.2.1") => POST(new NextRequest("https://test/api/facturas/requests", {
  method: "POST", body: JSON.stringify(body), headers: { "x-forwarded-for": address },
}));
const submissions = () => rpc.mock.calls.filter(([name]) => name === "cfdi_submit_v1");

describe("customer CFDI intake", () => {
  let status: string;
  let hits: Map<string, number>;

  beforeEach(() => {
    vi.stubEnv("SUPABASE_SECRET_KEY", "cfdi-request-test");
    getLocale.mockReset().mockResolvedValue("en");
    status = "created";
    intake.data.factura_requests_enabled = true;
    intake.error = null;
    hits = new Map();
    rpc.mockReset().mockImplementation(async (name, args) => {
      if (name !== "rate_limit_hit") return { data: { status, id: "private-request-id" }, error: null };
      const count = (hits.get(args.p_bucket) ?? 0) + 1;
      hits.set(args.p_bucket, count);
      return { data: count, error: null };
    });
  });
  afterEach(() => vi.unstubAllEnvs());

  it.each([
    { source: "assisted" }, { restaurantId: "xyz" }, { locale: "fr" }, { rfc: "bad" },
    { legalName: " ".repeat(3) }, { legalName: "x".repeat(301) }, { legalName: "x\0y" },
    { fiscalCp: 12345 }, { fiscalCp: "1234" }, { regimen: "6X6" }, { uso: "s01" }, { email: "x@@host.test" },
    { folio: " " }, { folio: "x".repeat(65) }, { purchaseDate: "2023-02-29" },
    { purchaseDate: "2024-02-30" }, { amount: "12.34" }, { amount: 12.345 }, { amount: 0 },
    { amount: 10_000_001 }, { currency: "mxn" }, { currency: "US" }, { orderIds },
  ])("rejects malformed fields %o before submitting", async bad => {
    const res = await request({ ...manual, ...bad });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: en.apiErr.facturas.invalid });
    expect(submissions()).toHaveLength(0);
    expect(hits.size).toBe(1);
  });

  it("rejects malformed JSON in Spanish", async () => {
    getLocale.mockResolvedValue("es");
    const res = await POST(new NextRequest("https://test/api/facturas/requests", { method: "POST", body: "{" }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: es.apiErr.facturas.invalid });
    expect(submissions()).toHaveLength(0);
  });

  it("submits a normalized manual reference with optional email and no orders", async () => {
    const res = await request({ ...manual, email: " Mail@Example.test ", actor: "owner" });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(await res.json()).toEqual({ ok: true });
    expect(submissions()).toEqual([["cfdi_submit_v1", {
      p_restaurant: restaurantId, p_source: "manual", p_order_ids: null, p_folio: "ABC-123",
      p_purchase_date: "2024-02-29", p_amount: 12.34, p_currency: "MXN", p_rfc: "XAXX010101000",
      p_legal_name: "Test Company", p_fiscal_cp: "01234", p_regimen: "616", p_uso: "S01",
      p_email: "mail@example.test", p_locale: "en", p_actor: "customer", p_staff_user: null,
    }]]);
  });

  it("requires a ticket for the selected restaurant and refuses unsigned or mixed references", async () => {
    for (const bad of [
      { ...fields, source: "ticket", orderIds },
      { ...ticket(), restaurantId: orderIds[0] },
      { ...ticket(), orderIds },
      { ...ticket(), folio: "ABC" },
      { ...ticket(), ticketToken: ticket().ticketToken + "x" },
      { ...manual, ticketToken: ticket().ticketToken },
    ]) expect((await request(bad)).status).toBe(400);
    expect(submissions()).toHaveLength(0);
  });

  it("passes only the signed orders and returns an identical acknowledgment for a replay", async () => {
    const fresh = await request(ticket());
    status = "claimed";
    const replay = await request(ticket());
    expect([fresh.status, replay.status]).toEqual([200, 200]);
    expect(await fresh.json()).toEqual(await replay.json());
    expect(submissions()[0][1]).toMatchObject({ p_order_ids: orderIds, p_folio: null, p_amount: null, p_email: null });
  });

  it("reports the claimed state only for a verified ticket that opted in", async () => {
    status = "claimed";
    const signed = await request({ ...ticket(), reportStatus: true });
    expect(await signed.json()).toEqual({ ok: true, status: "claimed" });
    const typed = await request({ ...manual, reportStatus: true });
    expect(await typed.json()).toEqual({ ok: true });
  });

  it("reports a machine-readable closed state to the intake form", async () => {
    status = "closed";
    const result = await request({ ...manual, reportStatus: true });
    expect(result.status).toBe(409);
    expect(await result.json()).toEqual({ status: "closed", error: en.apiErr.facturas.closed });
  });

  it.each(["not_found", "not_settled", "claimed"])("gives manual requests a generic acknowledgment for %s", async result => {
    status = result;
    const res = await request(manual);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it.each([
    ["not_found", 404, en.apiErr.facturas.notFound],
    ["not_settled", 409, en.apiErr.facturas.notSettled],
    ["closed", 409, en.apiErr.facturas.closed],
    ["invalid", 400, en.apiErr.facturas.invalid],
    ["unexpected", 503, en.apiErr.generic],
  ])("maps a ticket's %s status", async (result, code, message) => {
    status = result;
    const res = await request(ticket());
    expect(res.status).toBe(code);
    expect(await res.json()).toEqual({ error: message });
  });

  it("limits the room before parsing and shares the restaurant ceiling across addresses and UUID case", async () => {
    const first = await request(manual);
    expect(first.status).toBe(200);
    const room = [...hits.keys()].find(key => key.startsWith("cfdi-submit:"))!;
    hits.set(room, 50);
    expect((await request(null)).status).toBe(429);
    hits.set(`cfdi-submit-manual:${restaurantId}`, 100);
    expect((await request({ ...manual, restaurantId: restaurantId.toUpperCase() }, "192.0.2.2")).status).toBe(429);
    expect(submissions()).toHaveLength(1);
    // Manual requests spent their allowance; a signed ticket keeps its own.
    expect((await request(ticket(), "192.0.2.3")).status).toBe(200);
    expect(rpc).toHaveBeenCalledWith("rate_limit_hit", { p_bucket: room, p_window_seconds: 900 });
  });

  it("refuses both kinds of request once the restaurant takes invoices elsewhere", async () => {
    intake.data.factura_requests_enabled = false;
    for (const body of [manual, ticket()]) {
      const res = await request(body);
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({ error: en.apiErr.facturas.elsewhere });
    }
    intake.error = { message: "down" };
    expect((await request(manual)).status).toBe(503);
    expect(submissions()).toHaveLength(0);
  });

  it("refuses submission when the limiter is unavailable", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "no counter" } });
    expect((await request(manual)).status).toBe(429);
    expect(submissions()).toHaveLength(0);
  });
});
