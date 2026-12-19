// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LocaleProvider } from "@/lib/i18n/context";
import RecipeDialog from "../RecipeDialog.react-component";

const fetchRequest = vi.fn();
const router = { refresh: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("@/components/ui/Toast.react-component", () => ({ useToast: () => vi.fn() }));
vi.mock("@/components/ui/ConfirmDialog.react-component", () => ({ useConfirm: () => vi.fn() }));

let host: HTMLDivElement;
let root: Root;
const product = { id: "dish", name: "Café", price: 30, discount_pct: 0, emoji: null, modifiers: [], is_addon: false };
const milk = { id: "milk", name: "Leche", unit: "ml" as const, unit_cost: 0.1, currency: "MXN" };

beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", fetchRequest);
  fetchRequest.mockReset();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

function render(withMilk = false) {
  const recipes = withMilk ? [{ item_id: product.id, ingredient_id: milk.id, quantity: 20, mod_label: null, mod_option: null }] : [];
  return act(async () => root.render(<LocaleProvider locale="es">
    <RecipeDialog product={product} recipes={recipes} ingredients={withMilk ? [milk] : []}
      feeRate={0} taxPct={0} currency="MXN" onClose={vi.fn()} />
  </LocaleProvider>));
}

async function type(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  await act(async () => { input.dispatchEvent(new Event("input", { bubbles: true })); });
}

async function choose(select: HTMLSelectElement, value: string) {
  select.value = value;
  await act(async () => { select.dispatchEvent(new Event("change", { bubbles: true })); });
}

function inputs() { return Array.from(host.querySelectorAll<HTMLInputElement>("input")); }
function picker() { return host.querySelector<HTMLSelectElement>(".tt-recipe-ingredient")!; }
function submit() {
  return act(async () => { host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
}
async function fillIngredient() {
  const [name, size, price] = inputs();
  await type(name, "  Azúcar  morena  ");
  await type(size, "1");
  await type(price, "32.50");
}

it("creates and selects the first ingredient from an empty list in Spanish", async () => {
  fetchRequest.mockResolvedValueOnce(Response.json({ ok: true, id: "sugar" }));
  await render();
  expect(host.textContent).toContain("Nuevo ingrediente");
  const unit = host.querySelector("select")!;
  expect(Array.from(unit.options, option => option.value)).toEqual(["g", "ml", "pza"]);
  await fillIngredient();
  await submit();
  expect(fetchRequest).toHaveBeenCalledOnce();
  const [url, request] = fetchRequest.mock.calls[0];
  expect(url).toBe("/api/costs/ingredients");
  expect(request.method).toBe("POST");
  expect(JSON.parse(request.body)).toEqual({
    name: "Azúcar morena", unit: "g", packSize: "1", packUnit: "kg", packPrice: "32.50",
  });
  expect(picker().value).toBe("sugar");
  expect(picker().selectedOptions[0].text).toBe("Azúcar morena");
});

it("keeps the target row's quantity and form values after a refusal, then saves it with the new ingredient", async () => {
  fetchRequest
    .mockResolvedValueOnce(Response.json({ error: "Ya existe un ingrediente con ese nombre." }, { status: 409 }))
    .mockResolvedValueOnce(Response.json({ ok: true, id: "sugar" }))
    .mockResolvedValueOnce(Response.json({ ok: true }));
  await render(true);
  expect(Array.from(picker().options, option => option.text)).toContain("+ Nuevo ingrediente");
  await choose(picker(), "new");
  await fillIngredient();
  await submit();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("Ya existe");
  expect(inputs()[0].value).toContain("Azúcar");
  await submit();
  expect(picker().value).toBe("sugar");
  expect(inputs()[0].value).toBe("20");
  await submit();
  const [url, request] = fetchRequest.mock.calls[2];
  expect(url).toBe("/api/costs/recipe");
  expect(request.method).toBe("PUT");
  expect(JSON.parse(request.body)).toEqual({ itemId: "dish", lines: [{ ingredientId: "sugar", quantity: "20" }] });
});
