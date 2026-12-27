// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const t = vi.hoisted(() => (key: string, values?: Record<string, string>) => values ? `${key} ${Object.values(values).join(" ")}` : key);
const router = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("@/lib/i18n/context", () => ({ useT: () => t, useLocale: () => ({ locale: "es" }) }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("@/components/dashboard/QrScanner.react-component", () => ({ default: () => null }));
import SaldoLoadCard from "../SaldoLoadCard.react-component";
import { canLoadSaldoAtTill } from "@/lib/saldo/till-visibility";

Object.assign(globalThis, { React, IS_REACT_ACT_ENVIRONMENT: true });

const CODE = "0123456789AB";
/** What the next request gets: an answer, or null for a connection that dies. */
let answers: ({ status: number; body: object } | null)[];
let sent: Record<string, unknown>[];
let root: Root;
let host: HTMLDivElement;

beforeEach(async () => {
  vi.clearAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  answers = [];
  sent = [];
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
    sent.push(JSON.parse(String(init.body)));
    const next = answers.shift();
    if (!next) throw new TypeError("offline");
    return Response.json(next.body, { status: next.status });
  }));
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root.render(<SaldoLoadCard terms={{ version: "v1", text: "The terms" }} />));
  await press("saldoLoad.open");
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

const submit = (): HTMLButtonElement => document.querySelector<HTMLButtonElement>("[role=dialog] button[type=submit]")!;
async function press(text: string): Promise<void> {
  const button = [...document.querySelectorAll("button")].find(b => b.textContent?.startsWith(text));
  if (!button) throw new Error(`no button "${text}"`);
  await act(async () => button.click());
}
async function type(selector: string, value: string): Promise<void> {
  const field = document.querySelector<HTMLInputElement | HTMLSelectElement>(selector)!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!.call(field, value);
    field.dispatchEvent(new Event(field.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
  });
}
const accept = (): Promise<void> => act(async () => document.querySelector<HTMLInputElement>("input[type=checkbox]")!.click());
async function fill(amount = "500"): Promise<void> {
  await type("#saldo-load-code", CODE);
  await type("#saldo-load-amount", amount);
  await accept();
}

it("needs a card, an amount of at least a peso and the customer's yes", async () => {
  expect(document.querySelector("[role=dialog]")!.textContent).toContain("The terms");
  await type("#saldo-load-code", CODE);
  await type("#saldo-load-amount", "500");
  expect(submit().disabled).toBe(true);
  await accept();
  expect(submit().disabled).toBe(false);
  for (const wrong of ["0.99", "", "abc", "1.005"]) {
    await type("#saldo-load-amount", wrong);
    expect(submit().disabled, wrong).toBe(true);
  }
});

it("sends exactly what was typed, shows the folio, and refreshes once closed", async () => {
  answers = [{ status: 200, body: { amountCents: 50000, folio: 12 } }];
  await fill();
  await act(async () => submit().click());
  expect(sent).toEqual([{ code: CODE, amountCents: 50000, rail: "cash", termsVersion: "v1", key: expect.any(String) }]);
  expect(document.querySelector("[role=dialog]")!.textContent).toContain("saldoLoad.folio 12");
  await press("menu.close");
  expect(router.refresh).toHaveBeenCalledTimes(1);
  expect(document.querySelector("[role=dialog]")).toBeNull();
});

it("asks for the voucher only for a terminal top-up", async () => {
  await fill();
  await type("#saldo-load-rail", "terminal");
  expect(submit().disabled).toBe(true);
  await type("#saldo-load-ref", " AB-1234 ");
  answers = [{ status: 200, body: { amountCents: 50000, folio: 1 } }];
  await act(async () => submit().click());
  expect(sent[0]).toMatchObject({ rail: "terminal", terminalRef: "AB-1234" });
});

it("repeats a lost request word for word, stays open meanwhile, and stores nothing", async () => {
  answers = [null, { status: 503, body: { error: "down" } }, { status: 200, body: { amountCents: 50000, folio: 3 } }];
  await fill();
  await act(async () => submit().click());
  expect(document.querySelector<HTMLInputElement>("#saldo-load-amount")!.disabled).toBe(true);
  await act(async () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  expect(document.querySelector("[role=dialog]")).not.toBeNull();
  expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toContain(CODE);
  await act(async () => submit().click());
  await act(async () => submit().click());
  expect(sent).toHaveLength(3);
  expect(sent[1]).toEqual(sent[0]);
  expect(sent[2]).toEqual(sent[0]);
  expect(document.querySelector("[role=dialog]")!.textContent).toContain("saldoLoad.folio 3");
});

it.each([
  ["the login ended", { status: 403, body: { error: "No access" } }],
  ["too many tries", { status: 429, body: { error: "Wait" } }],
  ["Saldo went off meanwhile", { status: 409, body: { error: "Off", refusal: "unavailable" } }],
])("keeps the same request when a retry is turned away before it is looked up: %s", async (_why, answer) => {
  answers = [null, answer, { status: 200, body: { amountCents: 50000, folio: 5 } }];
  await fill();
  for (let i = 0; i < 3; i++) await act(async () => submit().click());
  expect(sent[2]).toEqual(sent[0]);
  expect(document.querySelector("[role=dialog]")!.textContent).toContain("saldoLoad.folio 5");
});

it("lets a retry go once its refusal proves the first try credited nothing", async () => {
  answers = [null, { status: 409, body: { error: "Over the limit", refusal: "cap_balance" } }, null];
  await fill();
  await act(async () => submit().click());
  await act(async () => submit().click());
  expect(document.querySelector<HTMLInputElement>("#saldo-load-amount")!.disabled).toBe(false);
  await act(async () => submit().click());
  expect(sent[2].key).not.toBe(sent[0].key);
});

it("can be left when a lost answer is followed by a refusal that proves nothing", async () => {
  answers = [null, { status: 403, body: { error: "Signed out" } }];
  await fill();
  const leave = () => [...document.querySelectorAll("button")].find(b => b.textContent === "saldoLoad.leave");
  await act(async () => submit().click());
  expect(leave()).toBeUndefined();
  await act(async () => submit().click());
  expect(document.body.textContent).toContain("saldoLoad.checkFirst");
  await act(async () => leave()!.click());
  expect(document.querySelector("[role=dialog]")).toBeNull();
  expect(router.refresh).toHaveBeenCalled();
});

it("shows a refusal and starts a new request after it", async () => {
  answers = [{ status: 409, body: { error: "Over the limit" } }, { status: 200, body: { amountCents: 10000, folio: 4 } }];
  await fill();
  await act(async () => submit().click());
  expect(document.querySelector("[role=alert]")!.textContent).toBe("Over the limit");
  await type("#saldo-load-amount", "100");
  await act(async () => submit().click());
  expect(sent[1]).toMatchObject({ amountCents: 10000 });
  expect(sent[1].key).not.toBe(sent[0].key);
});

it("is offered to who may take one, and only while new Saldo is available", () => {
  for (const role of ["owner", "manager", "cashier"] as const) {
    expect(canLoadSaldoAtTill(role, true)).toBe(true);
    expect(canLoadSaldoAtTill(role, false)).toBe(false);
  }
  for (const role of ["waiter", "kitchen"] as const) expect(canLoadSaldoAtTill(role, true)).toBe(false);
});
