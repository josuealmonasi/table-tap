// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LocaleProvider } from "@/lib/i18n/context";
import type { Restaurant } from "@/lib/types";
import MenuEditor from "../MenuEditor.react-component";

const { edit, add, openRecipe } = vi.hoisted(() => ({ edit: vi.fn(), add: vi.fn(), openRecipe: vi.fn() }));
const dish = { id: "dish", name: "Café", price: 30, discount_pct: 0, emoji: null, modifiers: [], is_addon: false,
  category_id: "section", menu_id: "menu", available: true };
const menu = {
  loading: false, hasLoaded: true, loadFailed: false, links: {},
  menus: [{ id: "menu", name: "Menú" }],
  sections: [{ id: "section", menu_id: "menu", name: "Bebidas" }],
  products: [dish], addons: [], updateProduct: edit, addProduct: add,
};
const router = { refresh: vi.fn(), replace: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("@/hooks/useMenuEditor", () => ({ useMenuEditor: () => menu }));
vi.mock("@/lib/costs/menu-recipe-client", () => ({ openMenuRecipe: openRecipe }));
vi.mock("@/components/ui/ConfirmDialog.react-component", () => ({ useConfirm: () => vi.fn() }));
vi.mock("@/components/ui/Toast.react-component", () => ({ useToast: () => vi.fn() }));
vi.mock("../DishPhotoField.react-component", () => ({ default: () => null }));

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  add.mockResolvedValue("new-dish");
  openRecipe.mockResolvedValue({ product: dish, recipes: [], ingredients: [], feeRate: 0, taxPct: 0, currency: "MXN" });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

function render(costsAllowed: boolean) {
  return act(async () => root.render(<LocaleProvider locale="es">
    <MenuEditor restaurant={{ id: "r", currency: "MXN" } as Restaurant}
      menuId="menu" menuName="Menú" costsAllowed={costsAllowed} />
  </LocaleProvider>));
}

function dialog() { return document.querySelector('[role="dialog"]'); }

async function click(label: string) {
  const button = Array.from(document.querySelectorAll("button")).find(b => b.textContent?.trim() === label);
  expect(button, label).toBeDefined();
  await act(async () => button!.click());
}

async function createProduct() {
  const addButton = host.querySelector<HTMLButtonElement>(".tt-add-more")!;
  await act(async () => addButton.click());
  const [name, price] = Array.from(dialog()!.querySelectorAll("input"));
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    set.call(name, "Té");
    name.dispatchEvent(new Event("input", { bubbles: true }));
    set.call(price, "25");
    price.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => { dialog()!.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
}

it("opens the same recipe editor for an existing product", async () => {
  await render(true);
  await click("Café");
  expect(dialog()?.querySelector("h4")?.textContent).toBe("Receta");
  await click("Editar receta");
  expect(openRecipe).toHaveBeenCalledExactlyOnceWith("dish");
  expect(dialog()?.textContent).toContain("Receta: Café");
  expect(dialog()?.textContent).toContain("Nuevo ingrediente");
});

it("asks once after creation and dismisses without loading the recipe", async () => {
  await render(true);
  await createProduct();
  expect(add).toHaveBeenCalledOnce();
  expect(dialog()?.textContent).toContain("¿Agregar su receta ahora?");
  expect(openRecipe).not.toHaveBeenCalled();
  await click("Ahora no");
  expect(dialog()).toBeNull();
  await click("Café");
  expect(dialog()?.textContent).not.toContain("¿Agregar su receta ahora?");
});

it("loads the newly saved product by the ID returned from creation", async () => {
  await render(true);
  await createProduct();
  await click("Agregar receta");
  expect(openRecipe).toHaveBeenCalledExactlyOnceWith("new-dish");
});

it("leaves the add form open and shows no prompt when creation fails", async () => {
  add.mockResolvedValueOnce(undefined);
  await render(true);
  await createProduct();
  expect(dialog()?.querySelector("form")).toBeTruthy();
  expect(dialog()?.textContent).not.toContain("¿Agregar su receta ahora?");
});

it("hides both the recipe section and post-create prompt when Costs is unavailable", async () => {
  await render(false);
  await click("Café");
  expect(dialog()?.textContent).not.toContain("Editar receta");
  await click("Cancelar");
  await createProduct();
  expect(dialog()).toBeNull();
  expect(openRecipe).not.toHaveBeenCalled();
});
