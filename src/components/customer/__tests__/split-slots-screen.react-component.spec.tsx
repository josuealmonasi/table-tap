// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import SplitBillCard from "../SplitBillCard.react-component";
import { translate } from "@/lib/i18n";
import { en } from "@/lib/i18n/en";
vi.mock("@/lib/i18n/context", () => ({ useT: () => (key: string, vars?: Record<string, string | number>) => translate(en, key, vars) }));
let root: Root, el: HTMLDivElement;
const pay = vi.fn(), propose = vi.fn(), resize = vi.fn();
const slotSplit = {
  id: "split", shares: 3, status: "locked" as const, amount: 12, proposedBy: "member", joined: 1,
  mine: null, outstanding: 8, ownSince: 0, modelVersion: 2, revision: 4, currency: "MXN", frozen: true,
  slots: [
    { shareNo: 0, amountCents: 400, feeCents: 0, paid: true, paying: false },
    { shareNo: 1, amountCents: 400, feeCents: 0, paid: false, paying: true },
    { shareNo: 2, amountCents: 400, feeCents: 0, paid: false, paying: false },
  ],
};
async function render(split: typeof slotSplit | null = null, cardsEnabled = true, outstanding = 12) {
  await act(async () => root.render(<SplitBillCard split={split} diner="member" busy={false} currency="MXN"
    outstanding={outstanding} party={0} cardsEnabled={cardsEnabled} propose={propose} resize={resize} join={vi.fn()} cancel={vi.fn()} onPay={pay} />));
}
const peopleOptions = () => [...el.querySelectorAll("option")].map(o => Number(o.value));
async function choosePeople(people: number) {
  const select = el.querySelector<HTMLSelectElement>("select")!;
  await act(async () => {
    select.value = String(people);
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
beforeEach(() => {
  vi.stubGlobal("React", React); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks(); el = document.createElement("div"); root = createRoot(el);
});
afterEach(async () => { await act(async () => root.unmount()); vi.unstubAllGlobals(); });
it("offers 2 to 20 people with one phone and starts a real cash-only split", async () => {
  await render(null, false);
  expect(el.querySelector("input[type=checkbox]")).not.toBeNull();
  await act(async () => el.querySelector<HTMLInputElement>("input")!.click());
  expect(peopleOptions()).toEqual(Array.from({ length: 19 }, (_, n) => n + 2));
  const start = el.querySelector<HTMLButtonElement>("button")!;
  await act(async () => start.click());
  expect(propose).toHaveBeenCalledWith(2);
});
it("explains why a one-cent bill has no split control", async () => {
  await render(null, false, 0.01);
  expect(el.textContent).toContain("Each part needs at least one cent");
  expect(el.querySelector("input, select, button")).toBeNull();
});
it("presents a two-cent bill's only split count as text", async () => {
  await render(null, false, 0.02);
  await act(async () => el.querySelector<HTMLInputElement>("input")!.click());
  expect(el.querySelector("select")).toBeNull();
  expect(el.textContent).toContain("Only 2 parts are possible.");
  const start = el.querySelector<HTMLButtonElement>("button")!;
  expect(start.textContent).toBe("Divide between 2 people");
  await act(async () => start.click());
  expect(propose).toHaveBeenCalledWith(2);
});
it("caps the start selection at the live balance even when the amount falls", async () => {
  await render(null, false, 0.05);
  await act(async () => el.querySelector<HTMLInputElement>("input")!.click());
  expect(peopleOptions()).toEqual([2, 3, 4, 5]);
  await choosePeople(5);
  await render(null, false, 0.03);
  expect(peopleOptions()).toEqual([2, 3]);
  const people = Number(el.querySelector("select")!.value);
  await act(async () => el.querySelector<HTMLButtonElement>("button")!.click());
  expect(propose).toHaveBeenCalledWith(people);
});
it("caps resize at the frozen split amount even when the table owes more", async () => {
  await render({ ...slotSplit, amount: 0.04, frozen: false }, false, 12);
  expect(peopleOptions()).toEqual([2, 3, 4]);
  await choosePeople(4);
  expect(resize).toHaveBeenCalledWith(4);
});
it("keeps the fixed two-person split readable and cancellable", async () => {
  await render({ ...slotSplit, amount: 0.02, shares: 2, frozen: false }, false, 12);
  expect(el.querySelector("select")).toBeNull();
  expect(el.textContent).toContain("Only 2 parts are possible.");
  expect(el.textContent).toContain("Stop dividing this bill");
});
it("shows every paid, held and free part without legacy join controls", async () => {
  await render(slotSplit);
  expect(el.querySelectorAll("[data-split-slot]")).toHaveLength(3);
  expect(el.textContent).toContain("Paid"); expect(el.textContent).toContain("Someone is paying");
  expect(el.textContent).toContain("Free"); expect(el.textContent).not.toContain("split.join");
  expect(el.querySelectorAll("input:disabled")).toHaveLength(2);
});
it("explains a below-minimum part and keeps the waiter available", async () => {
  await render(slotSplit);
  await act(async () => el.querySelectorAll<HTMLInputElement>("input[type=checkbox]")[2].click());
  expect(el.textContent).toContain("Choose more parts or ask the waiter");
  expect([...el.querySelectorAll("button")].some(b => b.disabled && /Pay/.test(b.textContent ?? ""))).toBe(true);
});
it("pays several free parts as one selection", async () => {
  await render({ ...slotSplit, slots: slotSplit.slots.map(s => ({ ...s, amountCents: 600, paid: false, paying: false })) });
  await act(async () => {
    el.querySelectorAll<HTMLInputElement>("input")[0].click();
    el.querySelectorAll<HTMLInputElement>("input")[1].click();
  });
  const button = [...el.querySelectorAll("button")].find(b => /Pay/.test(b.textContent ?? ""))!;
  await act(async () => button.click());
  expect(pay).toHaveBeenCalledWith([0, 1], undefined, 0);
});

it("F6 slot chips and the pay button tip only frozen dishes and send the percentage", async () => {
  await render({ ...slotSplit, shares: 2, amount: 120, tipPrincipal: 100,
    slots: [0, 1].map(shareNo => ({ shareNo, amountCents: 6000, feeCents: 0, paid: false, paying: false })) } as typeof slotSplit);
  await act(async () => el.querySelectorAll<HTMLInputElement>("input[type=checkbox]")[0].click());
  const chip = [...el.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent?.startsWith("15%"))!;
  expect(chip.textContent).toContain("7.50");
  await act(async () => chip.click());
  const button = [...el.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent?.startsWith("Pay"))!;
  expect(button.textContent).toContain("67.50");
  await act(async () => button.click());
  expect(pay).toHaveBeenCalledWith([0], undefined, 15);
});
