// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { translate } from "@/lib/i18n";
import { en } from "@/lib/i18n/en";
import type { Combo } from "@/lib/promotions";
import type { MenuItem } from "@/lib/types";
import ComboDetailScreen from "../ComboDetailScreen.react-component";

vi.mock("@/lib/i18n/context", () => ({ useT: () => (key: string, vars?: Record<string, string | number>) => translate(en, key, vars) }));

it("explains the required choices before a tap and when a choice is removed", async () => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const el = document.createElement("div");
  const root = createRoot(el);
  const component = { itemId: "coffee", name: "Coffee", emoji: "☕", qty: 1 };
  const combo: Combo = { id: "deal", name: "Breakfast", emoji: "", description: null, price: 50, regularPrice: 60, components: [component] };
  const coffee = { id: component.itemId, modifiers: [{ label: "Milk", type: "multi", options: ["Oat"], required: true }] } as MenuItem;
  const onAdd = vi.fn();
  try {
    await act(async () => root.render(<ComboDetailScreen combo={combo} currency="MXN" itemsById={new Map([[coffee.id, coffee]])}
      extrasById={new Map()} extrasByProduct={{}} onBack={vi.fn()} onAdd={onAdd} />));
    const add = el.querySelector<HTMLButtonElement>(".tt-detail-actions button")!;
    const option = el.querySelector<HTMLButtonElement>(".tt-chip")!;
    expect(add.disabled).toBe(true);
    expect(el.querySelector('[role="status"]')?.textContent).toBe("Choose Coffee (Milk) to continue.");

    await act(async () => option.click());
    expect(add.disabled).toBe(false);
    expect(el.querySelector('[role="status"]')).toBeNull();
    await act(async () => add.click());
    expect(onAdd).toHaveBeenCalledWith(expect.objectContaining({ components: [{ ...component, mods: { Milk: ["Oat"] } }] }));

    await act(async () => option.click());
    expect(add.disabled).toBe(true);
    expect(el.querySelector('[role="status"]')?.textContent).toContain("Coffee (Milk)");
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
