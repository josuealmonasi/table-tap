// @vitest-environment jsdom
import React, { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import IngredientDialog from "../IngredientDialog.react-component";
import type { Ingredient } from "@/lib/costs/recipe-cost";

const send = vi.hoisted(() => vi.fn(async () => null));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/lib/i18n/context", () => ({ useT: () => (key: string) => key }));
vi.mock("@/components/ui/Modal.react-component", () => ({ Modal: ({ children }: { children: ReactNode }) => children }));
vi.mock("@/components/ui/Toast.react-component", () => ({ useToast: () => vi.fn() }));
vi.mock("@/hooks/useCostsSend", () => ({ useCostsSend: () => send }));

const milk: Ingredient = {
  id: "milk", name: "Milk", unit: "ml", pack_size: 1000, pack_price: 150,
  unit_cost: 0.15, supplier: null, currency: "MXN",
};
let element: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  send.mockClear();
  element = document.createElement("div");
  root = createRoot(element);
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

async function open(unitLocked: boolean, ingredient: Ingredient | null = milk): Promise<void> {
  await act(async () => root.render(
    <IngredientDialog open ingredient={ingredient} unitLocked={unitLocked} currency="MXN"
      onClose={vi.fn()} onArchive={vi.fn()} />,
  ));
}

it("enables the unit select when editing an unused ingredient and resets the pack unit", async () => {
  await open(false);
  const unit = element.querySelector<HTMLSelectElement>("label select")!;
  expect(unit.disabled).toBe(false);
  expect(unit.value).toBe("ml");
  expect(element.textContent).not.toContain("costs.unitFixed");
  await act(async () => {
    unit.value = "g";
    unit.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(element.querySelector<HTMLSelectElement>('select[aria-label="costs.packUnit"]')?.value).toBe("kg");
  await act(async () => element.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  expect(send).toHaveBeenCalledWith("/api/costs/ingredients", "PATCH", expect.objectContaining({
    unit: "g", packSize: "1", packUnit: "kg", packPrice: "150",
  }));
});

it("shows the unit as plain text with a hint when it is locked", async () => {
  await open(true);
  expect(element.querySelector("label select")).toBeNull();
  expect(element.textContent).toContain("costs.unitName.ml");
  expect(element.textContent).toContain("costs.unitFixed");
  expect(element.querySelector('select[aria-label="costs.packUnit"]')).not.toBeNull();
});

it("keeps the unit selector for a new ingredient", async () => {
  await open(false, null);
  expect(element.querySelector<HTMLSelectElement>("label select")?.value).toBe("g");
});
