// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { messagesFor, translate } from "@/lib/i18n";
import type { SaldoStuckCase } from "@/lib/saldo/stuck-cases";

const mocks = vi.hoisted(() => ({ refresh: vi.fn(), toast: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mocks.refresh }) }));
vi.mock("@/components/ui/Toast.react-component", () => ({ useToast: () => mocks.toast }));
vi.mock("@/lib/i18n/context", () => ({ useLocale: () => ({ locale: "en" }),
  useT: () => (key: string, vars?: Record<string, string | number>) => translate(messagesFor("en"), key, vars) }));
import AdminSaldoCases from "../AdminSaldoCases.react-component";

vi.stubGlobal("React", React);
vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

const shared = { restaurant_id: "r", restaurant: "Cafe", created_at: "2026-12-10T18:00:00Z", livemode: false, stripe_account: "acct_1", topup_cents: 10000 };
const dispute: SaldoStuckCase = { ...shared, kind: "dispute", id: "c1", stripe_id: "dp_1", provider_status: "lost", disputed_minor: 10000,
  currency: "MXN", frozen_cents: 7000, shortfall_cents: 3000, moved: [{ currency: "MXN", amount_minor: -6000 }], evidence: "seen" };
const charge: SaldoStuckCase = { ...shared, kind: "charge", id: "c2", stripe_id: "pi_1" };

let root: Root, host: HTMLDivElement;
const fetcher = vi.fn();
const show = (cases: SaldoStuckCase[] | null) => act(async () => root.render(<AdminSaldoCases cases={cases} />));
const button = (text: string, within: ParentNode = document) => [...within.querySelectorAll("button")].filter(b => b.textContent === text).at(-1)!;
function fill(field: HTMLSelectElement | HTMLTextAreaElement, value: string): void {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!.call(field, value);
  field.dispatchEvent(new Event(field.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetcher);
  fetcher.mockResolvedValue({ ok: true });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

it("is absent without cases, and says so when they could not be read", async () => {
  await show([]);
  expect(host.innerHTML).toBe("");
  await show(null);
  expect(host.textContent).toContain("could not be read");
});

it("settles a chargeback only with an answer and a reason, on the facts it showed", async () => {
  await show([dispute]);
  await act(async () => button("Settle").click());
  const dialog = document.querySelector("[role=dialog]")!;
  expect(dialog.textContent).toContain("-MX$60.00");
  expect(dialog.textContent).toContain("dp_1");
  const submit = button("Settle", dialog);
  expect(submit.disabled).toBe(true);
  await act(async () => { fill(dialog.querySelector("select")!, "taken"); fill(dialog.querySelector("textarea")!, "Kept by the bank"); });
  expect(dialog.textContent).toContain("MX$70.00 is taken off");
  expect(dialog.textContent).toContain("MX$30.00 already spent is the restaurant's loss");
  fetcher.mockResolvedValueOnce({ ok: false, json: async () => ({ error: "Stripe reported something new" }) });
  await act(async () => submit.click());
  expect(dialog.querySelector("[role=alert]")?.textContent).toBe("Stripe reported something new");
  await act(async () => submit.click());
  expect(JSON.parse(fetcher.mock.calls[1][1].body)).toEqual({ id: "r", caseId: "c1", action: "taken", evidence: "seen", note: "Kept by the bank" });
  expect(mocks.refresh).toHaveBeenCalledTimes(1);
});

it("reads a charge again without asking anything", async () => {
  await show([charge]);
  await act(async () => button("Read again").click());
  expect(JSON.parse(fetcher.mock.calls[0][1].body)).toEqual({ id: "r", caseId: "c2", action: "retry" });
});
