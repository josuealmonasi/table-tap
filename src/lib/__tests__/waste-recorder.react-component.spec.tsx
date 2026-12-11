// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import WasteRecorder from "@/components/dashboard/costs/WasteRecorder.react-component";
import { MAX_RECIPE_QUANTITY } from "@/lib/costs/input";
import { en } from "@/lib/i18n/en";
import { translate } from "@/lib/i18n";

const state = vi.hoisted(() => ({ bodies: [] as Record<string, unknown>[] }));
vi.mock("@/lib/i18n/context", () => ({
  useT: () => (key: string, vars?: Record<string, string | number>) => translate(en, key, vars),
}));
vi.mock("@/components/ui/Toast.react-component", () => ({ useToast: () => () => {} }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock("@/hooks/useWhen", () => ({ useWhen: () => () => "today" }));
vi.mock("@/hooks/useCostsSend", () => ({ useCostsSend: () => Object.assign(
  async (_: string, _method: string, body: Record<string, unknown>) => { state.bodies.push(body); return null; },
  { pending: () => false, unconfirmed: () => false, frozen: () => null },
) }));
const host = document.createElement("div");
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); state.bodies = []; vi.unstubAllGlobals(); });
async function change(selector: string, value: string) {
  await act(async () => {
    const element = host.querySelector(selector)!;
    const prototype = element instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLSelectElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(element, value);
    element.dispatchEvent(new Event(element instanceof HTMLInputElement ? "input" : "change", { bubbles: true }));
  });
}

it("R7-6 asks for the wasted product's required choice and sends its oat milk and extra", async () => {
  await act(async () => root.render(<WasteRecorder choices={[{ kind: "product", id: "latte", label: "Latte", unit: "pza",
    modifiers: [{ label: "Milk", type: "single", options: ["Whole", "Oat"], required: true }],
    extras: [{ id: "shot", label: "Shot" }],
  }]} today={[]} canSeeCost={false} currency="MXN" timeZone="UTC" />));
  await change("select", "product:latte");
  await change('input[inputmode="numeric"]', "0.5");
  await act(async () => host.querySelectorAll<HTMLButtonElement>('[role="radio"]')[3].click());
  const save = () => host.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  expect(save().disabled).toBe(true);
  const milk = [...host.querySelectorAll("label")].find(l => l.textContent?.includes("Milk"))?.querySelector("select");
  expect(milk, "the waste form asks for Milk").toBeTruthy();
  await change('select[name="Milk"]', "Oat");
  await act(async () => host.querySelector<HTMLInputElement>('input[value="shot"]')!.click());
  expect(save().disabled).toBe(true);
  expect(host.querySelector("#waste-quantity-hint")?.textContent).toContain("whole number of dishes");
  await act(async () => host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  expect(state.bodies).toHaveLength(0);
  await change('input[inputmode="numeric"]', "2");
  await act(async () => save().click());
  expect(state.bodies[0]).toMatchObject({ itemId: "latte", quantity: "2", mods: { Milk: "Oat" }, extras: ["shot"] });
});

it.each([
  ["g", en.costs.unitShort.kg, MAX_RECIPE_QUANTITY / 1000],
  ["ml", en.costs.unitShort.l, MAX_RECIPE_QUANTITY / 1000],
  ["pza", en.costs.unitShort.pza, MAX_RECIPE_QUANTITY],
] as const)("checks waste in the shown unit for %s and sends base units", async (unit, shown, limit) => {
  await act(async () => root.render(<WasteRecorder choices={[{ kind: "ingredient", id: "pantry", label: "Pantry", unit }]}
    today={[]} canSeeCost={false} currency="MXN" timeZone="UTC" />));
  await change("select", "ingredient:pantry");
  await act(async () => host.querySelector<HTMLButtonElement>('[role="radio"]')!.click());
  const save = host.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  await change('input[inputmode="decimal"]', String(limit + 0.001));
  expect(save.disabled).toBe(true);
  expect(host.querySelector("#waste-quantity-hint")?.textContent).toContain(`${limit} ${shown}`);
  await change('input[inputmode="decimal"]', String(limit));
  expect(save.disabled).toBe(false);
  await act(async () => save.click());
  expect(state.bodies[0]).toMatchObject({ ingredientId: "pantry", quantity: MAX_RECIPE_QUANTITY });
});
