// @vitest-environment jsdom
import React, { act } from "react";
import { NextRequest } from "next/server";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LocaleProvider } from "@/lib/i18n/context";

// Owner, 2026-12-22: a restaurant can stop taking invoice requests here. Every
// ticket that carries the link and the page behind it must agree with it.
const state = vi.hoisted(() => ({ row: {} as Record<string, unknown>, error: null as object | null, updates: [] as object[], role: "manager" }));
const rows: Record<string, unknown[]> = {};
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ from: (table: string) => {
  const q = { select: () => q, eq: () => q, in: () => q, update: (value: object) => { state.updates.push(value); return q; },
    single: async () => ({ data: state.row, error: state.error }), maybeSingle: async () => ({ data: state.row, error: state.error }),
    then: (done: (value: unknown) => unknown) => Promise.resolve({ data: rows[table] ?? [], error: null }).then(done) };
  return q;
} }) }));
vi.mock("@/lib/api-guard", () => ({ actingManager: async () => ({ restaurantId: "r", role: state.role, email: "m@example.test" }) }));
vi.mock("@/lib/plan-guard", () => ({ frozenBlocks: async () => null, planBlocks: async () => null }));
vi.mock("@/lib/activity-log", () => ({ logEvent: vi.fn() }));
vi.mock("@/lib/public-menu-cache", () => ({ invalidatePublicMenu: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }), notFound: vi.fn() }));
vi.mock("@/lib/i18n/server", () => ({ getLocale: async () => "es" }));
import FacturaPage from "@/app/r/[restaurantId]/factura/page";
import { POST as saveSettings } from "@/app/api/settings/route";
import FacturaCard from "@/components/dashboard/settings/FacturaCard.react-component";
import ReceiptFacturaLink from "@/components/customer/ReceiptFacturaLink.react-component";
import { invoiceActorNames } from "@/lib/facturas/actors";
import type { FacturasStaff } from "@/lib/facturas/staff";
import { receiptFacturaUrl } from "@/lib/receipt-factura";
import { createAdminClient } from "@/lib/supabase/admin";
import { ticketPlace } from "@/lib/ticket-place";

const restaurantId = "aabc0000-0000-4000-8000-000000000000";
const orders = [{ id: "babc0000-0000-4000-8000-000000000001" }];
let host: HTMLDivElement, root: Root;
beforeEach(() => {
  vi.stubGlobal("React", React); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubEnv("SUPABASE_SECRET_KEY", "factura-switch-test");
  Object.assign(state, { row: { name: "Bistro", factura_requests_enabled: true, factura_contact: null }, error: null, updates: [], role: "manager" });
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
const mount = (node: React.ReactNode) => act(async () => root.render(<LocaleProvider locale="es">{node}</LocaleProvider>));
const page = async () => renderToStaticMarkup(<LocaleProvider locale="es">
  {await FacturaPage({ params: Promise.resolve({ restaurantId }), searchParams: Promise.resolve({}) })}</LocaleProvider>);

describe("the ticket's link", () => {
  it("is left out only when the restaurant switched requests off", async () => {
    expect(receiptFacturaUrl({ restaurantId, orders }, undefined, true)).toContain("/factura?t=");
    expect(receiptFacturaUrl({ restaurantId, orders }, undefined, undefined)).toContain("/factura?t=");
    expect(receiptFacturaUrl({ restaurantId, orders }, undefined, false)).toBeUndefined();
    state.row = { name: "Bistro", factura_requests_enabled: false };
    expect((await ticketPlace(createAdminClient(), restaurantId, key => key)).facturaRequests).toBe(false);
  });

  it.each([[null, null], [undefined, `/r/${restaurantId}/factura`], ["/signed", "/signed"]])("on the diner's phone, %s shows %s", async (facturaUrl, href) => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ facturaUrl })));
    await mount(<ReceiptFacturaLink restaurantId={restaurantId} orderIds={[orders[0].id]} />);
    expect(host.querySelector("a")?.getAttribute("href") ?? null).toBe(href);
  });
});

describe("the invoice page", () => {
  it("shows the form when on, or when the setting cannot be read", async () => {
    expect(await page()).toContain("Enviar solicitud");
    state.error = { message: "down" };
    expect(await page()).toContain("Enviar solicitud");
  });

  it("sends the customer to the restaurant when off, with its contact if there is one", async () => {
    state.row = { name: "Bistro", factura_requests_enabled: false, factura_contact: "facturas@bistro.test" };
    const html = await page();
    expect(html).not.toContain("<form");
    expect(html).toContain("Bistro");
    expect(html).toContain("facturas@bistro.test");
    state.row = { name: "Bistro", factura_requests_enabled: false, factura_contact: null };
    expect(await page()).not.toContain("Contacto:");
  });
});

describe("the setting", () => {
  const post = (body: object) => saveSettings(new NextRequest("https://test/api/settings", { method: "POST", body: JSON.stringify(body) }));
  it.each(["owner", "manager"])("is the %s's to change", async role => {
    state.role = role;
    expect((await post({ factura_requests_enabled: false, factura_contact: "  55 1234 5678 " })).status).toBe(200);
    expect(state.updates).toEqual([{ factura_requests_enabled: false, factura_contact: "55 1234 5678" }]);
    await post({ factura_contact: "   " });
    expect(state.updates[1]).toEqual({ factura_contact: null });
  });
  it.each([{ factura_requests_enabled: "no" }, { factura_requests_enabled: null }, { factura_contact: "x".repeat(161) }, { factura_contact: 5 }])(
    "refuses %o", async body => {
      expect((await post(body)).status).toBe(400);
      expect(state.updates).toEqual([]);
    });
  it("asks for a contact only when off, and puts the switch back when saving fails", async () => {
    const save = vi.fn(async () => false);
    await mount(<FacturaCard enabled contact="" saving={false} save={save} />);
    expect(host.querySelector("form")).toBeNull();
    const box = host.querySelector<HTMLInputElement>("input[type=checkbox]")!;
    await act(async () => box.click());
    expect(save).toHaveBeenCalledWith({ factura_requests_enabled: false });
    expect(box.checked).toBe(true);
    save.mockResolvedValue(true);
    await act(async () => box.click());
    expect(host.querySelector("form")).not.toBeNull();
  });
});

it("names who worked on a request, by email when they have no name", async () => {
  const [ana, luis, gone] = ["1", "2", "3"].map(n => `${n}abc0000-0000-4000-8000-000000000001`);
  rows.profiles = [{ user_id: ana, full_name: " Ana Ruiz " }, { user_id: luis, full_name: "" }];
  rows.staff = [{ user_id: ana, email: "ana@example.test" }, { user_id: luis, email: "luis@example.test" }];
  const staff = { db: createAdminClient(), restaurant: { id: "r" } } as unknown as FacturasStaff;
  expect(await invoiceActorNames(staff, ["customer", ana, luis, gone])).toEqual({ [ana]: "Ana Ruiz", [luis]: "luis@example.test" });
});
