// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { messagesFor, translate } from "@/lib/i18n";

const state = vi.hoisted(() => ({ locale: "en" as "en" | "es" }));
vi.mock("@/lib/i18n/context", () => ({
  useT: () => (key: string, vars?: Record<string, string | number>) => translate(messagesFor(state.locale), key, vars),
  useLocale: () => ({ locale: state.locale }),
}));
vi.mock("@/components/ui/Modal.react-component", () => ({ Modal: ({ children }: { children: React.ReactNode }) => <div role="dialog">{children}</div> }));
import HeldResolutionForm from "../HeldResolutionForm.react-component";

let host: HTMLDivElement, root: Root;
const t = (key: string) => translate(messagesFor(state.locale), key);
const withdrawal = { id: "w-1", currency: "MXN", kind: "withdrawal", amount: 80, note: "Devuelto al cliente", actor_email: "m@example.com", created_at: "2026-11-25T12:30:00Z" };
const answer = (withdrawals: unknown[]) => ({ ok: true, json: async () => ({ restaurantId: "r", shiftId: "s", shiftCurrency: "MXN", withdrawals }) });
const sale = { posRef: "sale", restaurantId: "r", at: "2026-11-25T12:00:00Z", method: "cash" as const, currency: "MXN", collector: "c@example.com",
  items: [], charge: { subtotal: 80, serviceFee: 0, tip: 0, discount: 0, total: 80 } };

beforeEach(() => {
  vi.stubGlobal("React", React); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); state.locale = "en";
  host = document.createElement("div"); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); vi.unstubAllGlobals(); });

// sweep-live 11: a withdrawal recorded after the form opened never appeared
// until the form was closed and reopened, losing the typed reason.
it.each(["en", "es"] as const)("finds a withdrawal recorded after the form opened and keeps the typed reason (%s)", async locale => {
  state.locale = locale;
  const fetch = vi.fn().mockResolvedValueOnce(answer([])).mockResolvedValue(answer([withdrawal]));
  vi.stubGlobal("fetch", fetch);
  await act(async () => root.render(<HeldResolutionForm sale={sale} currentCurrency="MXN" busy={false} onClose={() => {}} onSubmit={async () => {}} />));
  const returned = host.querySelector<HTMLInputElement>('input[value="returned_cash"]')!;
  await act(async () => returned.click());
  const reason = host.querySelector("textarea")!;
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
  await act(async () => { setter.call(reason, "Cliente pidió su dinero"); reason.dispatchEvent(new Event("input", { bubbles: true })); });
  expect(host.textContent).toContain(t("heldResolve.recordPayout"));
  expect(host.querySelectorAll("option").length, "only the placeholder").toBe(1);

  const again = [...host.querySelectorAll("button")].find(b => b.textContent === t("heldResolve.reloadPayouts"))!;
  await act(async () => again.click());
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(host.textContent).toContain("Devuelto al cliente");
  expect(host.querySelector("textarea")!.value).toBe("Cliente pidió su dinero");
});
