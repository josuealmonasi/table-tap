// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import QrCard from "@/components/dashboard/tables/QrCard.react-component";
import TableRow from "@/components/dashboard/tables/TableRow.react-component";
import { ConfirmProvider } from "@/components/ui/ConfirmDialog.react-component";
import { ToastProvider } from "@/components/ui/Toast.react-component";
import { LocaleProvider } from "@/lib/i18n/context";
import { qrSvg } from "@/lib/qr";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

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

function button(container: Element, label: string): HTMLButtonElement {
  const match = [...container.querySelectorAll("button")].find(el => el.textContent === label);
  if (!match) throw new Error(`Button not found: ${label}`);
  return match;
}

it.each(["?k=table-key_123", ""])("shows and copies the exact table QR URL (%s)", async query => {
  const table = { id: "table-7", label: "7", restaurant_id: "restaurant-1" };
  const url = `https://example.test/r/${table.restaurant_id}/t/${table.id}${query}`;
  const svg = await qrSvg(url);
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", Object.create(navigator, { clipboard: { value: { writeText } } }));

  await act(async () => root.render(
    <LocaleProvider locale="es">
      <ToastProvider>
        <ConfirmProvider>
          <TableRow
            table={table}
            qr={{ url, svg }}
            status={{ free: true, owed: 0, orders: 0 }}
            currency="MXN"
            onRename={vi.fn()}
            onDelete={vi.fn()}
          />
        </ConfirmProvider>
      </ToastProvider>
    </LocaleProvider>,
  ));

  const qrUrl = host.querySelector(".tt-qr-card a")?.getAttribute("href");
  expect(qrUrl).toBe(url);
  const qrActions = host.querySelector(".tt-qr-actions")!;
  await act(async () => button(qrActions, "NFC").click());
  const dialog = host.querySelector('[role="dialog"]')!;
  expect(dialog.getAttribute("aria-label")).toBe("Calcomanía NFC para Mesa 7");
  expect(dialog.querySelector(".tt-qr-url")?.textContent).toBe(qrUrl);
  await act(async () => button(dialog, "Copiar enlace").click());
  expect(writeText).toHaveBeenCalledExactlyOnceWith(qrUrl);
  expect(host.querySelector('[role="status"]')?.textContent).toBe("Enlace copiado.");
});

it("keeps the NFC action off the restaurant-wide QR", async () => {
  const url = "https://example.test/r/restaurant-1";
  const svg = await qrSvg(url);
  await act(async () => root.render(
    <LocaleProvider locale="en">
      <QrCard title="Restaurant" qr={{ url, svg }} downloadName="restaurant-qr" />
    </LocaleProvider>,
  ));
  expect([...host.querySelectorAll("button")].map(el => el.textContent)).toEqual(["Download", "Print"]);
});
