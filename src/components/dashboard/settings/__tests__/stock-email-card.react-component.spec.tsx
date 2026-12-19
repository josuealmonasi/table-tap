// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Locale } from "@/lib/i18n";
import { LocaleProvider } from "@/lib/i18n/context";
import { withDefaults } from "@/lib/stock-email/settings";
import StockEmailCard from "../StockEmailCard.react-component";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const fetcher = vi.fn();
const pending = { id: "r1", email: "expired@example.test", status: "pending", confirm_sent_at: "2026-11-20T18:00:00Z" };
const stopped = { ...pending, id: "r2", email: "stopped@example.test", status: "stopped" };
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-04T19:00:00Z"));
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", fetcher);
  fetcher.mockReset();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const reply = (data: object) => ({ ok: true, json: async () => data });
async function render(locale: Locale = "en", productsAllowed = true, ingredientsAllowed = true) {
  await act(async () => root.render(<LocaleProvider locale={locale}>
    <StockEmailCard productsAllowed={productsAllowed} ingredientsAllowed={ingredientsAllowed} />
  </LocaleProvider>));
}

it.each([
  ["en", "Unsubscribed", "Invitation expired"],
  ["es", "Dejó de recibirlo", "Invitación vencida"],
] as const)("shows stopped and expired rows, frees stopped slots, and resends by re-adding in %s", async (locale, optOut, expiry) => {
  fetcher.mockResolvedValue(reply({ settings: withDefaults({ enabled: true }), recipients: [pending, stopped], max: 2 }));
  await render(locale);
  expect(host.textContent).toContain(expiry);
  expect(host.textContent).toContain(optOut);
  expect(host.querySelector("input[type=email]")).not.toBeNull();

  for (const recipient of [pending, stopped]) {
    const button = host.querySelector<HTMLButtonElement>(`li button[aria-label$="${recipient.email}"]`)!;
    expect(button.disabled).toBe(false);
    await act(async () => button.click());
    expect(fetcher).toHaveBeenLastCalledWith("/api/stock-email", expect.objectContaining({
      method: "POST", body: JSON.stringify({ email: recipient.email }),
    }));
  }
});

it("explains an ingredients-only report paused after a downgrade", async () => {
  fetcher.mockResolvedValue(reply({
    settings: withDefaults({ enabled: true, products: false, ingredients: true }), recipients: [],
  }));
  await render("en", true, false);
  expect(host.querySelector('[role="status"]')?.textContent).toContain("The email is paused.");
});

it("lets a locked owner turn the schedule off through the card", async () => {
  fetcher.mockResolvedValue(reply({
    settings: withDefaults({ enabled: true }), recipients: [stopped], locked: true, canDisable: true,
  }));
  await render();
  expect(host.querySelector("input[type=email]")).toBeNull();
  const toggle = host.querySelector<HTMLInputElement>("input[type=checkbox]")!;
  expect(toggle.checked).toBe(true);
  expect(toggle.disabled).toBe(false);
  await act(async () => toggle.click());
  const save = host.querySelector<HTMLButtonElement>("button[type=submit]")!;
  expect(save.disabled).toBe(false);
  fetcher.mockResolvedValue(reply({ settings: withDefaults({ enabled: false }), recipients: [stopped] }));
  await act(async () => save.click());
  expect(fetcher).toHaveBeenLastCalledWith("/api/stock-email", expect.objectContaining({
    method: "PATCH", body: JSON.stringify({ enabled: false }),
  }));
  expect(toggle.disabled).toBe(true);
});
