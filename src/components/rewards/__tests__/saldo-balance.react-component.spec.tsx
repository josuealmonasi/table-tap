// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CardSaldo } from "@/lib/saldo/card-balance";
import { takeReturn } from "@/lib/saldo/top-up-attempt";

const t = vi.hoisted(() => (key: string, values?: Record<string, string>) => values ? `${key} ${Object.values(values).join(" ")}` : key);
vi.mock("@/lib/i18n/context", () => ({ useT: () => t, useLocale: () => ({ locale: "es" }) }));
import SaldoBalance from "../SaldoBalance.react-component";

Object.assign(globalThis, { React, IS_REACT_ACT_ENVIRONMENT: true });
const CODE = "0123456789AB";
const VIEW = "a".repeat(32);
const base: CardSaldo = { availableCents: 5000, frozen: false, canTopUp: true, lastTopup: { folio: 12, amountCents: 10000 } };
const reload = vi.fn();
const assign = vi.fn();
let answers: ({ status: number; body: object } | null)[];
let sent: Record<string, unknown>[];
let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  answers = [];
  sent = [];
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
    sent.push(JSON.parse(String(init.body)));
    const next = answers.shift();
    if (!next) throw new TypeError("offline");
    return Response.json(next.body, { status: next.status });
  }));
  vi.stubGlobal("location", { ...window.location, assign });
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

async function show(saldo: Partial<CardSaldo> = {}): Promise<void> {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root.render(<SaldoBalance saldo={{ ...base, ...saldo }} restaurantId="venue" code={CODE} view={VIEW}
    terms={{ version: "v1", text: "The terms" }} onReload={reload} />));
}
const button = (text: string) => [...document.querySelectorAll("button")].find(b => b.textContent?.startsWith(text));
const submit = (): HTMLButtonElement => document.querySelector<HTMLButtonElement>("button[type=submit]")!;
const pay = (): Promise<void> => act(async () => submit().click());
async function type(value: string): Promise<void> {
  const field = document.querySelector<HTMLInputElement>("#card-saldo-amount")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function fill(value = "200"): Promise<void> {
  await act(async () => button("cardSaldo.open")!.click());
  await type(value);
  await act(async () => document.querySelector<HTMLInputElement>("input[type=checkbox]")!.click());
}

it("shows the balance and receipt, and no top-up where none would be accepted", async () => {
  await show({ canTopUp: false });
  expect(host.textContent).toContain("cardSaldo.folio 12");
  expect(button("cardSaldo.open")).toBeUndefined();
});

it("needs the terms accepted and at least a peso", async () => {
  await show();
  await act(async () => button("cardSaldo.open")!.click());
  await type("200");
  expect(host.textContent).toContain("The terms");
  expect(submit().disabled).toBe(true);
  await act(async () => document.querySelector<HTMLInputElement>("input[type=checkbox]")!.click());
  expect(submit().disabled).toBe(false);
  await type("0.50");
  expect(submit().disabled).toBe(true);
});

it("goes to Stripe, remembers which card to reopen, and never stores the code", async () => {
  answers = [{ status: 200, body: { status: "pending", url: "https://checkout.stripe.com/x" } }];
  await show();
  await fill();
  await pay();
  expect(sent[0]).toEqual({ restaurantId: "venue", code: CODE, amountCents: 20000, termsVersion: "v1", key: expect.any(String) });
  expect(assign).toHaveBeenCalledWith("https://checkout.stripe.com/x");
  expect(submit().disabled).toBe(true);
  expect(JSON.stringify({ ...sessionStorage, ...localStorage })).not.toContain(CODE);
  expect(takeReturn()).toBe(VIEW);
  expect(takeReturn()).toBeNull();
});

it("asks for the same page after a lost answer, and for a new one after a refusal or another amount", async () => {
  answers = [null, { status: 503, body: {} }, { status: 409, body: { error: "Over the limit" } }, { status: 409, body: {} }, null];
  await show();
  await fill();
  for (let i = 0; i < 4; i++) await pay();
  await type("100");
  await pay();
  const keys = sent.map(s => s.key);
  expect([keys[1], keys[2]]).toEqual([keys[0], keys[0]]);
  expect(new Set(keys).size).toBe(3);
});

it("reads the card again when that top-up was already paid", async () => {
  answers = [{ status: 200, body: { status: "credited", folio: 13 } }];
  await show();
  await fill();
  await pay();
  expect(reload).toHaveBeenCalledTimes(1);
  expect(assign).not.toHaveBeenCalled();
});
