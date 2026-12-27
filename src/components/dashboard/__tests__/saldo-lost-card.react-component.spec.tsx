// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SaldoCardRequest, SaldoLostAccount } from "@/lib/saldo/card-request-view";

const t = vi.hoisted(() => (key: string, values?: Record<string, string>) => values ? `${key} ${Object.values(values).join(" ")}` : key);
const toast = vi.hoisted(() => vi.fn());
const router = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("@/lib/i18n/context", () => ({ useT: () => t, useLocale: () => ({ locale: "es" }) }));
vi.mock("@/components/ui/Toast.react-component", () => ({ useToast: () => toast }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("@/hooks/useBadges", () => ({ badgesChanged: vi.fn() }));
vi.mock("@/components/loyalty/CardDownload.react-component", () => ({ default: () => "the card" }));
import SaldoLostCard from "../SaldoLostCard.react-component";

Object.assign(globalThis, { React, IS_REACT_ACT_ENVIRONMENT: true });

const account: SaldoLostAccount = { accountId: "a", frozen: false, availableCents: 5000, waiting: false,
  topup: { fundingId: "f", folio: 12, amountCents: 10000, createdAt: "2026-12-10T10:00:00Z" } };
const request: SaldoCardRequest = { id: "q", action: "reissue", reason: "Showed it", folio: 12, createdAt: "2026-12-10T10:00:00Z",
  askedBy: "ana@x", mine: false, approved: false };
let found: SaldoLostAccount;
let answers: ({ status: number; body: object } | null)[];
let sent: { url: string; body: Record<string, unknown> }[];
let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.clearAllMocks();
  found = account;
  answers = [];
  sent = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    if (url.endsWith("/find")) return Response.json(found);
    sent.push({ url, body: JSON.parse(String(init.body)) });
    const next = answers.shift();
    if (!next) throw new TypeError("offline");
    return Response.json(next.body, { status: next.status });
  }));
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

async function show(requests: SaldoCardRequest[] = [], alone = false): Promise<void> {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root.render(<SaldoLostCard requests={requests} alone={alone} timeZone="America/Mexico_City" />));
}
const button = (text: string) => [...document.querySelectorAll("button")].find(b => b.textContent === text);
const press = (text: string): Promise<void> => act(async () => { button(text)!.click(); });
const submit = (): Promise<void> => act(async () => document.querySelector<HTMLButtonElement>("[role=dialog] button[type=submit]")!.click());
async function type(selector: string, value: string): Promise<void> {
  const field = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function look(): Promise<void> {
  await type(".tt-stamp-type-row input", "12");
  await press("saldoRefund.look");
}

it("offers only the freeze while the balance can still be spent", async () => {
  await show();
  await look();
  expect(button("saldoLost.freeze")).toBeDefined();
  expect(button("saldoLost.reissue")).toBeUndefined();
  expect(button("saldoLost.unfreeze")).toBeUndefined();
});

it("offers a new card only with a top-up behind it, and nothing while a request waits", async () => {
  found = { ...account, frozen: true, topup: null };
  await show();
  await look();
  expect(button("saldoLost.reissue")).toBeUndefined();
  expect(button("saldoLost.unfreeze")).toBeDefined();
  found = { ...account, frozen: true, waiting: true };
  await look();
  expect(button("saldoLost.unfreeze")).toBeUndefined();
});

it("repeats a lost answer under the same key, and starts again when the reason changes", async () => {
  answers = [null, { status: 409, body: { error: "Already" } }, { status: 200, body: {} }];
  await show();
  await look();
  await press("saldoLost.freeze");
  await type("#saldo-lost-reason", "Reported lost");
  await submit();
  await submit();
  expect(document.querySelector("[role=dialog] [role=alert]")!.textContent).toBe("Already");
  await type("#saldo-lost-reason", "Stolen");
  await submit();
  expect(sent[1]).toEqual(sent[0]);
  expect(sent[2].body.key).not.toBe(sent[0].body.key);
  expect(document.querySelector("[role=dialog]")).toBeNull();
});

it("asks for the new card with the top-up that proves it", async () => {
  found = { ...account, frozen: true };
  answers = [{ status: 200, body: {} }];
  await show();
  await look();
  await press("saldoLost.reissue");
  await type("#saldo-lost-reason", "Showed the receipt");
  await submit();
  expect(sent[0]).toMatchObject({ url: "/api/saldo/card/request", body: { accountId: "a", action: "reissue", fundingId: "f" } });
});

it("lets whoever asked only withdraw, and shows the approver the new card", async () => {
  answers = [{ status: 200, body: { status: "approved", face: { printedCode: "x" }, qr: {} } }];
  await show([{ ...request, mine: true }]);
  expect(button("dash.approve")).toBeUndefined();
  expect(button("saldoLost.withdraw")).toBeDefined();
  await act(async () => root.render(<SaldoLostCard requests={[request]} alone={false} timeZone="America/Mexico_City" />));
  await press("dash.approve");
  expect(sent[0]).toEqual({ url: "/api/saldo/card/decide", body: { requestId: "q", approve: true } });
  expect(document.querySelector("[role=dialog]")!.textContent).toContain("the card");
});

it("says what each answer did to the balance", async () => {
  answers = [{ status: 200, body: { action: "unfreeze", status: "approved" } }, { status: 200, body: { action: "unfreeze", status: "rejected" } }];
  await show([{ ...request, action: "unfreeze" }]);
  await press("dash.approve");
  expect(toast).toHaveBeenLastCalledWith("saldoLost.activeAgain");
  await press("dash.reject");
  expect(toast).toHaveBeenLastCalledWith("saldoLost.closed");
});

it("keeps a card approved minutes ago within reach, and cannot reject it", async () => {
  await show([{ ...request, approved: true }]);
  expect(button("saldoLost.seeCard")).toBeDefined();
  expect(button("dash.reject")).toBeUndefined();
});

it("lets an owner with nobody else to ask approve their own request", async () => {
  answers = [{ status: 200, body: {} }, { status: 200, body: { action: "unfreeze", status: "approved" } }];
  found = { ...account, frozen: true };
  await show([{ ...request, action: "unfreeze", mine: true }], true);
  expect(host.textContent).toContain("saldoLost.mineAlone");
  await look();
  await press("saldoLost.unfreeze");
  expect(document.querySelector("[role=dialog]")!.textContent).toContain("saldoLost.explainAlone.unfreeze");
  await type("#saldo-lost-reason", "Card turned up");
  await submit();
  expect(toast).toHaveBeenLastCalledWith("saldoLost.askedAlone");
  await press("dash.approve");
  expect(sent[1]).toEqual({ url: "/api/saldo/card/decide", body: { requestId: "q", approve: true } });
});
