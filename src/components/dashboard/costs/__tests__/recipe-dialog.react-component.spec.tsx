// @vitest-environment jsdom
import React, { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import RecipeDialog from "@/components/dashboard/costs/RecipeDialog.react-component";
import { choiceValue } from "@/components/dashboard/costs/RecipeLineRow.react-component";
import { MAX_RECIPE_LINES } from "@/lib/costs/input";
import type { Ingredient, RecipeLine } from "@/lib/costs/recipe-cost";
import type { CostedProduct } from "@/lib/costs/server";

const { send } = vi.hoisted(() => ({ send: vi.fn(async () => null) }));
vi.mock("@/hooks/useCostsSend", () => ({ useCostsSend: () => send }));
vi.mock("@/hooks/useDirtyClose", () => ({ useDirtyClose: (_: boolean, close: () => void) => close }));
vi.mock("@/lib/i18n/context", () => ({ useT: () => (key: string, vars?: { n?: number }) => vars?.n ? `${key} ${vars.n}` : key }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/components/ui/Toast.react-component", () => ({ useToast: () => vi.fn() }));
vi.mock("@/components/ui/Modal.react-component", () => ({ Modal: ({ children }: { children: ReactNode }) => children }));

const product: CostedProduct = {
  id: "latte", name: "Latte", emoji: null, price: 50, discount_pct: 0, is_addon: false, menuName: "Drinks",
  modifiers: [{ label: "Milk", type: "single", options: ["Oat"], required: false }],
};
const ingredients: Ingredient[] = Array.from({ length: MAX_RECIPE_LINES + 1 }, (_, index) => ({
  id: `ingredient-${index}`, name: `Ingredient ${index}`, unit: "ml", pack_size: 1000,
  pack_price: 30, unit_cost: 0.03, supplier: null, currency: "MXN",
}));
const savedLines: RecipeLine[] = ingredients.map(i => ({
  item_id: product.id, ingredient_id: i.id, quantity: 20, mod_label: null, mod_option: null,
}));
const host = document.createElement("div");
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  send.mockClear();
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const render = (recipes: RecipeLine[]) => act(async () => root.render(<RecipeDialog product={product} ingredients={ingredients}
  recipes={recipes} feeRate={0} taxPct={0} currency="MXN" onClose={vi.fn()} />));
const rows = () => [...host.querySelectorAll(".tt-recipe-line")];
const save = () => host.querySelector<HTMLButtonElement>('button[type="submit"]')!;
const add = () => [...host.querySelectorAll("button")].find(button => button.textContent?.includes("costs.recipeAdd"))!;
const rowError = (row: Element) => row.querySelector(".tt-field-error")?.textContent;
const submit = () => act(async () => host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));

async function change(row: Element, selector: string, value: string) {
  const field = row.querySelector<HTMLInputElement | HTMLSelectElement>(selector)!;
  const isInput = field instanceof HTMLInputElement;
  const prototype = isInput ? HTMLInputElement.prototype : HTMLSelectElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event(isInput ? "input" : "change", { bubbles: true }));
  });
}

it("flags incomplete and duplicate rows before Save and accepts the same ingredient for different choices", async () => {
  await render(savedLines.slice(0, 1));
  await act(async () => add().click());
  const [first, second] = rows();
  expect(rowError(second)).toBe("costs.recipeIngredientRequired");
  await change(second, ".tt-recipe-ingredient", ingredients[0].id);
  expect(rowError(second)).toBe("costs.recipeAmountRequired");
  await change(second, "input", "0");
  expect(rowError(second)).toBe("costs.recipeAmountRequired");
  expect(save().disabled).toBe(true);
  await submit();
  expect(send).not.toHaveBeenCalled();

  await change(second, "input", "20");
  expect(rowError(first)).toBe("apiErr.recipeDuplicate");
  expect(rowError(second)).toBe("apiErr.recipeDuplicate");
  expect(save().disabled).toBe(true);
  await change(second, ".tt-recipe-when", choiceValue("Milk", "Oat"));
  expect(rows().map(rowError)).toEqual([undefined, undefined]);
  expect(save().disabled).toBe(false);
  await submit();
  expect(send).toHaveBeenCalledWith("/api/costs/recipe", "PUT", { itemId: product.id, lines: [
    { ingredientId: ingredients[0].id, quantity: "20" },
    { ingredientId: ingredients[0].id, quantity: "20", modLabel: "Milk", modOption: "Oat" },
  ] });
});

it("allows exactly the shared line limit and blocks adding another", async () => {
  await render(savedLines.slice(0, MAX_RECIPE_LINES));
  expect(rows()).toHaveLength(MAX_RECIPE_LINES);
  expect(add().disabled).toBe(true);
  await act(async () => add().click());
  expect(rows()).toHaveLength(MAX_RECIPE_LINES);
  expect(host.textContent).toContain(`apiErr.recipeTooLong ${MAX_RECIPE_LINES}`);
  expect(save().disabled).toBe(false);
});

it("flags a saved row past the shared line limit until it is removed", async () => {
  await render(savedLines);
  expect(rowError(rows()[MAX_RECIPE_LINES])).toBe(`apiErr.recipeTooLong ${MAX_RECIPE_LINES}`);
  expect(save().disabled).toBe(true);
  await submit();
  expect(send).not.toHaveBeenCalled();
  await act(async () => rows()[MAX_RECIPE_LINES].querySelector<HTMLButtonElement>("button")!.click());
  expect(save().disabled).toBe(false);
});
