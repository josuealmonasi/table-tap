// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import FacturaIntake from "@/components/customer/FacturaIntake.react-component";
import { messagesFor, translate } from "@/lib/i18n";

vi.mock("@/lib/i18n/context", () => ({
  useLocale: () => ({ locale: "en" }),
  useT: () => (key: string) => translate(messagesFor("en"), key),
}));

const restaurantId = "00000000-0000-4000-8000-000000000001";
const purchase = { restaurantName: "Bistro", folio: "ORD-100", purchaseDate: "2026-12-07",
  total: 12.34, currency: "MXN", intakeOpen: true };
const fiscal = { rfc: "ABC010101AB1", legalName: "Example Company", fiscalCp: "01234", regimen: "601", uso: "G03" };
const copy = messagesFor("en");
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

async function mount(ticketToken?: string) {
  await act(async () => root.render(<FacturaIntake restaurantId={restaurantId} ticketToken={ticketToken} invalidTicket={false} />));
}

async function submit(values: Record<string, string>) {
  for (const [key, value] of Object.entries(values)) {
    host.querySelector<HTMLInputElement>(`[name="${key}"]`)!.value = value;
  }
  await act(async () => {
    host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
}

it.each([
  [{ ok: true }, copy.factura.success],
  [{ ok: true, status: "claimed" }, copy.apiErr.facturas.claimed],
])("resolves and submits a signed receipt to the appropriate acknowledgment", async (answer, message) => {
  const fetchMock = vi.fn<(path: string, options: RequestInit) => Promise<Response>>()
    .mockResolvedValueOnce(Response.json(purchase))
    .mockResolvedValueOnce(Response.json(answer));
  vi.stubGlobal("fetch", fetchMock);

  await mount("signed-ticket");
  expect(host.textContent).toContain(purchase.folio);
  expect(host.textContent).toContain("$12.34 MXN");
  expect(host.querySelector("[name=amount]")).toBeNull();
  await submit(fiscal);

  expect(fetchMock.mock.calls.map(([path]) => path)).toEqual(["/api/facturas/resolve", "/api/facturas/requests"]);
  const body = JSON.parse(fetchMock.mock.calls[1][1].body as string);
  expect(body).toMatchObject({ ...fiscal, source: "ticket", ticketToken: "signed-ticket", reportStatus: true });
  expect(body).not.toHaveProperty("amount");
  expect(host.querySelector("[role=status]")?.textContent).toBe(message);
});

it("blocks invalid manual submissions and handles a closed request", async () => {
  const fetchMock = vi.fn(async () => Response.json({ status: "closed", error: copy.apiErr.facturas.closed }, { status: 409 }));
  vi.stubGlobal("fetch", fetchMock);
  await mount();

  await submit({});
  expect(fetchMock).not.toHaveBeenCalled();
  expect(host.querySelector("[name=folio]")?.getAttribute("aria-invalid")).toBe("true");

  await submit({ ...fiscal, folio: purchase.folio, purchaseDate: purchase.purchaseDate, amount: "12.34", currency: "MXN" });
  expect(fetchMock).toHaveBeenCalledOnce();
  expect(host.querySelector("[role=status]")?.textContent).toBe(copy.apiErr.facturas.closed);
});

it("shows a closed purchase with no fiscal form", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ...purchase, intakeOpen: false })));
  await mount("signed-ticket");
  expect(host.textContent).toContain(purchase.folio);
  expect(host.querySelector("form")).toBeNull();
  expect(host.querySelector("[role=status]")?.textContent).toBe(copy.apiErr.facturas.closed);
});
