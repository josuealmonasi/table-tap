// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { MenuItem, Restaurant } from "@/lib/types";
import PosScreen from "../PosScreen.react-component";
import TableOrderScreen from "../../waiter/TableOrderScreen.react-component";

const router = vi.hoisted(() => ({ refresh: vi.fn(), push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("@/lib/i18n/context", () => {
  const t = (key: string) => key;
  return { useT: () => t, useLocale: () => ({ locale: "en" }) };
});
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => {
    const channel = { on: () => channel, subscribe: () => channel };
    return { auth: { getSession: async () => ({ data: { session: null } }) }, channel: () => channel, removeChannel: vi.fn() };
  },
}));

// The pickup desk polls its own route; this test is about the till's sales and cash reads.
vi.mock("@/components/dashboard/pickup/PickupDesk.react-component", () => ({ default: () => null }));

const dish = {
  id: "food", category_id: "menu", name: "Soup", available: true,
  price: 50, modifiers: [], dietary: [], stock: null,
} as unknown as MenuItem;
const props = {
  restaurant: { id: "r", name: "Cafe", currency: "MXN", service_pct: 0 } as Restaurant,
  categories: [{ id: "menu", restaurant_id: "r", menu_id: "lunch", name: "Menu", sort_order: 0 }],
  extras: [], extrasByProduct: {}, promos: [], combos: [], closedNow: false, dietaryTags: [],
  canEmailReceipt: false,
};
const fetchRead = vi.fn();
let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("React", React);
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  vi.stubGlobal("fetch", fetchRead);
  router.refresh.mockClear();
  fetchRead.mockReset();
  localStorage.clear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("keeps the POS edit note and disables Update when its item leaves the menu", async () => {
  localStorage.setItem("tt-pos-cart:r", JSON.stringify([{
    itemId: dish.id, cartId: 1, name: dish.name, price: dish.price, qty: 1, mods: {}, extras: [],
  }]));
  await act(async () => root.render(<PosScreen {...props} items={[dish]} />));
  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label^="cart.editItem"]')!.click());
  const note = host.querySelector("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(note, "No onions");
    note.dispatchEvent(new Event("input", { bubbles: true }));
  });

  await act(async () => root.render(<PosScreen {...props} items={[]} />));

  expect(host.querySelector("textarea")).toBe(note);
  expect(note.value).toBe("No onions");
  expect(host.querySelector('[role="dialog"]')?.textContent).toContain("pos.itemNoLongerForSale");
  expect([...host.querySelectorAll("button")].find(button => button.textContent?.includes("item.updateItem"))?.disabled).toBe(true);
});

it("refreshes waiter tables and the held-cash close guard without a sale or a page refresh", async () => {
  const one = { id: "one", label: "Table One" };
  await act(async () => root.render(<>
    <TableOrderScreen {...props} items={[]} tables={[one]} />
    <PosScreen {...props} items={[]} shiftId="shift" shiftOpen heldCashWaiting={1} />
  </>));
  const close = [...host.querySelectorAll("button")].find(button => button.textContent === "shift.close");
  expect(close?.disabled).toBe(true);
  expect(host.querySelector("select")?.textContent).not.toContain("Table Two");
  fetchRead.mockImplementation(async (path: string) =>
    Response.json(path === "/api/table-order" ? [one, { id: "two", label: "Table Two" }] : 0));
  await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
  expect(host.querySelector("select")?.textContent).toContain("Table Two");
  expect(close?.disabled).toBe(false);
  expect(fetchRead.mock.calls.map(([path]) => path).sort()).toEqual(["/api/cash-shift", "/api/table-order"]);
  expect(router.refresh).not.toHaveBeenCalled();
});
