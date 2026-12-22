import { NextRequest } from "next/server";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as transition } from "@/app/api/facturas/staff/transition/route";
import { POST as match } from "@/app/api/facturas/staff/match/route";
import { GET as exportCsv } from "@/app/api/facturas/staff/export/route";
import FacturasPage from "@/app/dashboard/facturas/page";
import { actingDecider, actingFrontOfHouse, actingStaff } from "@/lib/api-guard";
import { findInvoiceOrders } from "@/lib/facturas/reads";
import { invoiceCandidates } from "@/lib/facturas/match";
import { facturasStaffLimited, type FacturasStaff } from "@/lib/facturas/staff";
import { navItemsFor } from "@/lib/nav";
import { messagesFor, translate } from "@/lib/i18n";

const { rpc, from, getLocale, getMember } = vi.hoisted(() => ({
  rpc: vi.fn(), from: vi.fn(), getLocale: vi.fn(), getMember: vi.fn(),
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ rpc, from }) }));
vi.mock("@/lib/i18n/server", () => ({ getLocale }));
vi.mock("@/lib/current-user", () => ({ currentUser: async () => ({}) }));
vi.mock("@/lib/membership", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/membership")>(), getMember,
}));

const restaurantId = "aaaa0000-0000-4000-8000-000000000000";
const userId = "bbbb0000-0000-4000-8000-000000000000";
const requestId = "cccc0000-0000-4000-8000-000000000000";
const orderId = "dddd0000-0000-4000-8000-000000000000";
const codes = "ORD-DDDD00";
/** The one sale the search finds, whatever it is filtered by. */
const sales = () => {
  const query = { select: () => query, eq: () => query, not: () => query, gt: () => query, gte: () => query, lte: () => query,
    order: () => query, limit: () => query,
    returns: async () => ({ data: [{ id: orderId, total: 12.34, currency: "MXN", created_at: "2026-12-01T18:00:00Z", offline_at: null }], error: null }) };
  return query;
};
const offered = (request = requestId) =>
  invoiceCandidates({ db: { from: sales }, restaurant: { id: restaurantId } } as unknown as FacturasStaff, request, codes);
const post = (body: unknown, contentType = "application/json") =>
  new NextRequest("https://test/api/facturas/staff", {
    method: "POST", body: JSON.stringify(body), headers: { "Content-Type": contentType },
  });

describe("staff invoice authority and outcomes", () => {
  let authorized: boolean;
  let outcome: string;
  let hits: number;
  beforeEach(() => {
    authorized = true;
    outcome = "ok";
    hits = 1;
    vi.stubEnv("SUPABASE_SECRET_KEY", "cfdi-match-test");
    from.mockReset().mockImplementation(sales);
    getLocale.mockReset().mockResolvedValue("en");
    getMember.mockReset().mockResolvedValue({
      user: { id: userId, email: "staff@example.test" }, membership: { restaurant: { id: restaurantId }, role: "manager" },
    });
    rpc.mockReset().mockImplementation(async name => ({
      data: name === "rate_limit_hit" ? hits : name === "cfdi_may_manage_v1" ? authorized : outcome,
      error: null,
    }));
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

  it("uses the tenant and actor from the session for both mutations", async () => {
    const body = { requestId, restaurantId: orderId, actor: orderId };
    expect((await transition(post({ ...body, to: "in_progress" }))).status).toBe(200);
    const [{ ref }] = await offered();
    expect((await match(post({ ...body, codes, refs: [ref] }))).status).toBe(200);
    expect(rpc).toHaveBeenCalledWith("cfdi_may_manage_v1", { p_restaurant: restaurantId, p_user: userId });
    expect(rpc).toHaveBeenCalledWith("cfdi_transition_v1", {
      p_request: requestId, p_restaurant: restaurantId, p_actor_user: userId,
      p_to: "in_progress", p_reason: null, p_cfdi_uuid: null,
    });
    expect(rpc).toHaveBeenCalledWith("cfdi_match_v1", {
      p_request: requestId, p_restaurant: restaurantId, p_actor_user: userId, p_order_ids: [orderId],
    });
  });

  it("denies an unsigned session, a refused role and an over-limit caller before writing", async () => {
    getMember.mockResolvedValueOnce({ user: null, membership: null });
    expect((await transition(post({ requestId, to: "in_progress" }))).status).toBe(403);
    authorized = false;
    expect((await match(post({ requestId, codes, refs: ["x"] }))).status).toBe(403);
    expect((await exportCsv(new NextRequest("https://test/api/facturas/staff/export"))).status).toBe(403);
    authorized = true;
    hits = 46;
    expect((await transition(post({ requestId, to: "in_progress" }))).status).toBe(429);
    expect(rpc.mock.calls.map(([name]) => name)).not.toContain("cfdi_transition_v1");
    expect(rpc.mock.calls.map(([name]) => name)).not.toContain("cfdi_match_v1");
  });

  it("keeps the denied IP quota separate from the API and detail allowances", async () => {
    const bucketHits = new Map<string, number>();
    rpc.mockImplementation(async (name, args) => ({
      data: name === "rate_limit_hit" ? bucketHits.get(args.p_bucket) ?? 181 : name === "cfdi_may_manage_v1" ? authorized : outcome,
      error: null,
    }));
    bucketHits.set(`cfdi-staff-api:${restaurantId}:${userId}`, 1);
    const request = post({ requestId, to: "in_progress" });
    getMember.mockResolvedValueOnce({ user: null, membership: null });
    expect((await transition(request)).status).toBe(429);
    expect((await transition(request)).status).toBe(200);
    const staff = { restaurant: { id: restaurantId }, userId } as FacturasStaff;
    expect(await facturasStaffLimited(staff, "detail")).toBe(true);
    expect(rpc).toHaveBeenCalledWith("rate_limit_hit", expect.objectContaining({ p_bucket: `cfdi-staff-detail:${restaurantId}:${userId}` }));
  });

  it("checks the detail quota before reading the request or searching orders", async () => {
    vi.stubGlobal("React", React);
    hits = 46;
    // The mock client only implements rpc, so a detail or order read would throw.
    const page = await FacturasPage({ searchParams: Promise.resolve({ request: requestId, codes: "PAY-1A2B3C4D" }) });
    expect(renderToStaticMarkup(page)).toContain("Too many requests");
    expect(rpc).toHaveBeenCalledWith("rate_limit_hit", expect.objectContaining({
      p_bucket: `cfdi-staff-detail:${restaurantId}:${userId}`,
    }));
  });

  it("rejects malformed, null or form content before a mutation", async () => {
    expect((await transition(post(null))).status).toBe(400);
    expect((await transition(post({ requestId, to: "rejected", reason: "  " }))).status).toBe(400);
    expect((await transition(post({ requestId, to: "issued", cfdiUuid: "bad" }))).status).toBe(400);
    expect((await match(post({ requestId, codes, refs: [null] }))).status).toBe(400);
    expect((await match(post({ requestId, orderIds: [orderId] }))).status).toBe(400);
    expect((await match(post({ requestId, codes, refs: ["x"] }, "text/plain"))).status).toBe(400);
    expect(rpc.mock.calls.map(([name]) => name)).not.toContain("cfdi_transition_v1");
    expect(rpc.mock.calls.map(([name]) => name)).not.toContain("cfdi_match_v1");
  });

  it.each([
    ["forbidden", "forbidden", 403], ["illegal", "illegal", 409], ["invalid", "invalid", 400],
    ["files_missing", "filesMissing", 409], ["uuid_taken", "uuidTaken", 409],
    ["unmatched", "unmatched", 409], ["sale_changed", "saleChanged", 409], ["closed", "closed", 409],
    ["not_settled", "notSettled", 409], ["claimed", "claimed", 409], ["not_found", "notFound", 404],
    ["stamp_mismatch", "stampMismatch", 409],
  ])("localizes %s and prevents caching in both languages", async (code, key, status) => {
    outcome = code;
    for (const locale of ["en", "es"] as const) {
      getLocale.mockResolvedValue(locale);
      const res = await transition(post({ requestId, to: "issued", cfdiUuid: orderId }));
      expect(res.status).toBe(status);
      const copy = translate(messagesFor(locale), `facturasStaff.errors.${key}`);
      expect(copy).not.toBe(`facturasStaff.errors.${key}`);
      expect(await res.json()).toEqual({ error: copy });
      expect(res.headers.get("cache-control")).toBe("private, no-store");
    }
  });

  it("limits the accountant to invoices and leaves authorization to SQL", async () => {
    getMember.mockResolvedValue({
      user: { id: userId }, membership: { restaurant: { id: restaurantId }, role: "contador" },
    });
    expect(navItemsFor("contador", () => false).map(item => item.href)).toEqual(["/dashboard/facturas"]);
    expect(await actingStaff()).toBeNull();
    expect(await actingFrontOfHouse()).toBeNull();
    expect(await actingDecider()).toBeNull();
    authorized = false;
    expect((await transition(post({ requestId, to: "in_progress" }))).status).toBe(403);
    authorized = true;
    expect((await transition(post({ requestId, to: "in_progress" }))).status).toBe(200);
  });

  it("offers sales without their order ids, and takes back only this request's own choices", async () => {
    const [candidate] = await offered();
    expect(candidate).toMatchObject({ code: codes, total: 12.34 });
    expect(JSON.stringify(candidate)).not.toContain(orderId);
    const [other] = await offered(orderId);
    for (const ref of [other.ref, orderId]) {
      expect((await match(post({ requestId, codes, refs: [candidate.ref, ref] }))).status).toBe(404);
    }
    expect(rpc.mock.calls.map(([name]) => name)).not.toContain("cfdi_match_v1");
  });

  it.each(["ORD-D", "ORD-DD", "ORD-DDD", "ORD-DDDD0"])("does not search for the part code %s", async code => {
    expect(await findInvoiceOrders({ db: { from }, restaurant: { id: restaurantId } } as unknown as FacturasStaff, code)).toEqual([]);
    expect(from).not.toHaveBeenCalled();
  });

  it("keeps a spaced payment code scoped to the ledger search", async () => {
    const query = {
      select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(),
      gte: vi.fn().mockReturnThis(), lte: vi.fn().mockReturnThis(),
      order: vi.fn().mockReturnThis(), limit: vi.fn().mockResolvedValue({ data: [], error: null }),
    };
    const ledger = vi.fn().mockReturnValue(query);
    const staff = { db: { from: ledger }, restaurant: { id: restaurantId } } as unknown as FacturasStaff;

    expect(await findInvoiceOrders(staff, "PAY 1A2B3C4D")).toEqual([]);
    expect(ledger.mock.calls).toEqual([["payments"]]);
    expect(query.eq).toHaveBeenCalledWith("restaurant_id", restaurantId);
    expect(query.gte).toHaveBeenCalledWith("id", "1a2b3c4d-0000-0000-0000-000000000000");
  });
});
