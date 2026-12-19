// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { formatMoney } from "@/lib/format";
import type { SaldoRefundRead } from "@/lib/saldo/refund-view";

const t = vi.hoisted(() => (key: string, values?: Record<string, string>) => values ? `${key} ${Object.values(values).join(" ")}` : key);
const toast = vi.hoisted(() => vi.fn());
const router = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("@/lib/i18n/context", () => ({ useT: () => t, useLocale: () => ({ locale: "es" }) }));
vi.mock("@/components/ui/Toast.react-component", () => ({ useToast: () => toast }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("@/components/dashboard/QrScanner.react-component", () => ({ default: () => null }));
import SaldoRefunds from "../SaldoRefunds.react-component";

const CODE = "0123456789AB";
const topup = { fundingId: "fund", createdAt: "2026-12-10T10:00:00Z", rail: "cash" as const, amountCents: 10000, leftCents: 7500, givenBackCents: 0 };
const account = (extra: object = {}) => ({ frozen: false, availableCents: 7500, moreTopups: false, topups: [{ ...topup, ...extra }] });
let read: SaldoRefundRead;
/** What the next refund gets: an answer, or null for a connection that dies. */
let answers: ({ status: number; body: object } | null)[];
let sent: { url: string; body: Record<string, unknown> }[];
let root: Root;
let host: HTMLDivElement;
Object.assign(globalThis, { React, IS_REACT_ACT_ENVIRONMENT: true });

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  read = { debts: [], moreDebts: false };
  answers = [];
  sent = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    if (url.endsWith("/read")) return Response.json({ ...read, ...(body.code && { account: read.account ?? null }) });
    sent.push({ url, body });
    const next = answers.shift();
    if (!next) throw new TypeError("offline");
    return Response.json(next.body, { status: next.status });
  }));
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

async function show(userId = "manager"): Promise<void> {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<SaldoRefunds restaurantId="venue" userId={userId} timeZone="America/Mexico_City" />));
}
async function reload(userId?: string): Promise<void> { await act(async () => root.unmount()); host.remove(); await show(userId); }
const find = (text: string) => [...document.querySelectorAll("button")].find(b => b.textContent?.startsWith(text));
async function press(text: string): Promise<void> {
  const button = find(text);
  if (!button) throw new Error(`no button "${text}"`);
  await act(async () => button.click());
}
async function type(selector: string, value: string): Promise<void> {
  const field = document.querySelector<HTMLInputElement | HTMLSelectElement>(selector)!;
  const proto = field instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event(field instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  });
}
async function openTopup(): Promise<void> {
  await type("[aria-label='saldoRefund.code']", CODE);
  await press("saldoRefund.look");
  await press("saldoRefund.open");
}

it("gives back the chosen part once, however often it is pressed", async () => {
  read.account = account();
  answers = [{ status: 200, body: { status: "succeeded" } }];
  await show();
  await openTopup();
  await type("#saldo-refund-amount", "20.5");
  const give = find("saldoRefund.give")!;
  await act(async () => { give.click(); give.click(); });
  expect(sent).toEqual([{ url: "/api/saldo/refund", body: { fundingId: "fund", amountCents: 2050, key: expect.any(String) } }]);
  expect(document.querySelector("[role='dialog']")).toBeNull();
  expect(toast).toHaveBeenCalledWith(`saldoRefund.done ${formatMoney(20.5, "MXN")}`);
  expect(localStorage).toHaveLength(0);
});

it("never sends more than is left, or something that is not an amount", async () => {
  read.account = account();
  await show();
  await openTopup();
  for (const wrong of ["75.01", "0", "", "abc", "1.234", "-5"]) {
    await type("#saldo-refund-amount", wrong);
    expect(find("saldoRefund.give")!.disabled, wrong).toBe(true);
  }
  await type("#saldo-refund-amount", "75");
  expect(find("saldoRefund.give")!.disabled).toBe(false);
});

it("asks for the terminal's reference on a top-up paid there", async () => {
  read.account = account({ rail: "terminal" });
  answers = [{ status: 200, body: { status: "succeeded" } }];
  await show();
  await openTopup();
  expect(find("saldoRefund.give")!.disabled).toBe(true);
  await type("#saldo-refund-ref", " R-42 ");
  await press("saldoRefund.give");
  expect(sent[0].body).toMatchObject({ terminalRef: "R-42", amountCents: 7500 });
});

it("resends the very same request after no answer, even after a reload, and allows no other meanwhile", async () => {
  read.account = account();
  answers = [null, { status: 429, body: { error: "wait" } }, { status: 200, body: { status: "succeeded" } }];
  await show();
  await openTopup();
  await press("saldoRefund.give");
  expect(document.querySelector("[role='dialog']")).toBeNull();
  expect(find("saldoRefund.open")!.disabled).toBe(true);
  expect(JSON.stringify({ ...localStorage })).not.toContain(CODE);
  await reload();
  // Being told to wait says nothing about the first send.
  await press("saldoRefund.again");
  expect(find("saldoRefund.again")).toBeDefined();
  await press("saldoRefund.again");
  expect(sent).toHaveLength(3);
  expect(sent[1]).toEqual(sent[0]);
  expect(sent[2]).toEqual(sent[0]);
  expect(find("saldoRefund.again")).toBeUndefined();
});

it("keeps one person's unanswered refund away from the next one to sign in", async () => {
  read.account = account();
  await show();
  await openTopup();
  await press("saldoRefund.give");
  await reload("owner");
  expect(find("saldoRefund.again")).toBeUndefined();
  await reload("manager");
  expect(find("saldoRefund.again")).toBeDefined();
});

it("a refund Stripe is still working on does not stop the next one", async () => {
  read.account = account({ rail: "stripe_checkout" });
  answers = [{ status: 200, body: { status: "pending" } }];
  await show();
  await openTopup();
  await press("saldoRefund.give");
  expect(toast).toHaveBeenCalledWith(`saldoRefund.stripeWorking ${formatMoney(75, "MXN")}`);
  expect(find("saldoRefund.open")!.disabled).toBe(false);
});

it("keeps the window open with the reason when the refund is refused", async () => {
  read.account = account();
  answers = [{ status: 409, body: { error: "open a shift" } }];
  await show();
  await openTopup();
  await press("saldoRefund.give");
  expect(document.querySelector("[role='dialog']")!.textContent).toContain("open a shift");
  expect(localStorage).toHaveLength(0);
});

it("lists money owed without a card, and settles only what Stripe gave up on", async () => {
  read.debts = [{ kind: "obligation", id: "working", amountCents: 2400, createdAt: topup.createdAt, canSettle: false },
    { kind: "refund", id: "failed", amountCents: 1200, createdAt: topup.createdAt, canSettle: true }];
  answers = [{ status: 200, body: { status: "succeeded" } }];
  await show();
  expect([...document.querySelectorAll("button")].filter(b => b.textContent === "saldoRefund.settle")).toHaveLength(1);
  await press("saldoRefund.settle");
  await type("#saldo-refund-way", "cash");
  await press("saldoRefund.give");
  expect(sent).toEqual([{ url: "/api/saldo/refund/settle", body: { kind: "refund", id: "failed", action: "cash", key: expect.any(String) } }]);
});

it("says the lists could not be read instead of showing nothing owed", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: "could not read" }, { status: 500 })));
  await show();
  expect(document.querySelector("[role='alert']")!.textContent).toBe("could not read");
});
