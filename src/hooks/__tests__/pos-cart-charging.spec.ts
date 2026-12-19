import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MAX_LINE_QTY } from "@/lib/pricing";

const set = vi.hoisted(() => vi.fn());
vi.mock("react", () => ({
  useEffect: (fn: () => void) => fn(),
  useRef: (v: unknown) => ({ current: v }),
  useState: (v: unknown) => [v, set],
}));
const { usePosCart } = await import("@/hooks/usePosCart");
let store: Map<string, string>;
beforeEach(() => {
  set.mockReset(); store = new Map();
  vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) });
});
afterEach(() => vi.unstubAllGlobals());
const line = { itemId: "tacos", name: "Tacos", emoji: "🌮", price: 50, qty: 1, mods: {}, cartId: 1 };

it("does not restore a cart whose sale was being charged when the page went away (C1)", () => {
  store.set("tt-pos-cart:r1", JSON.stringify([line]));
  store.set("tt-pos-cart:r1:charging", "sale-ref");
  usePosCart("r1");
  expect(set).not.toHaveBeenCalledWith([line]);
  expect(store.has("tt-pos-cart:r1")).toBe(false);
  expect(store.has("tt-pos-cart:r1:charging")).toBe(false);
});

it("restores an ordinary unfinished cart", () => {
  store.set("tt-pos-cart:r1", JSON.stringify([line]));
  usePosCart("r1");
  expect(set).toHaveBeenCalledWith([line]);
});

it("bl39 #1: restores an unanswered account charge so its retry reuses the same request", () => {
  const held = { request: JSON.stringify({ posRef: "acc-ref", method: "account" }), review: { name: "Ana", amount: 50, currency: "MXN" } };
  store.set("tt-pos-cart:r1", JSON.stringify([line]));
  store.set("tt-pos-cart:r1:account", JSON.stringify(held));
  usePosCart("r1");
  expect(set).toHaveBeenCalledWith([line]);
  expect(set).toHaveBeenCalledWith(held);
});

it("bl39 #1: holdAccount writes the request before sending and removes it once answered", () => {
  const cart = usePosCart("r1");
  const held = { request: "{}", review: { name: "Ana", amount: 50, currency: "MXN" } };
  cart.holdAccount(held);
  expect(JSON.parse(store.get("tt-pos-cart:r1:account")!)).toEqual(held);
  cart.holdAccount(null);
  expect(store.has("tt-pos-cart:r1:account")).toBe(false);
});

it("bl39 #1: clear removes the cart and its charging marker together, at once", () => {
  store.set("tt-pos-cart:r1", JSON.stringify([line]));
  const cart = usePosCart("r1");
  cart.charging("sale-ref");
  cart.clear();
  expect(store.has("tt-pos-cart:r1")).toBe(false);
  expect(store.has("tt-pos-cart:r1:charging")).toBe(false);
});

it("bl39 #4: a capped cart refuses a new line past its limit, but a plain twin still grows", () => {
  const plainLine = { ...line, mods: {} };
  const cart = usePosCart("r1", true, 2);
  expect(cart.add({ ...plainLine, itemId: "a" })).toBe(true);
  expect(cart.add({ ...plainLine, itemId: "b" })).toBe(true);
  expect(cart.add({ ...plainLine, itemId: "c" })).toBe(false);
  expect(cart.addOne({ ...plainLine, itemId: "a" })).toBe(true);
  expect(cart.addOne({ ...plainLine, itemId: "d" })).toBe(false);
});

it("quick-add creates a second line at the quantity cap and fills it on the next tap", () => {
  const cart = usePosCart("r1", false, 2);
  cart.add({ ...line, qty: MAX_LINE_QTY });
  expect(cart.addOne(line)).toBe(true);
  expect(set).toHaveBeenLastCalledWith([{ ...line, qty: MAX_LINE_QTY }, { ...line, cartId: 2 }]);
  expect(cart.addOne(line)).toBe(true);
  expect(set).toHaveBeenLastCalledWith([{ ...line, qty: MAX_LINE_QTY }, { ...line, cartId: 2, qty: 2 }]);
});

it("quick-add reports the line limit when the matching line and sale are full", () => {
  const cart = usePosCart("r1", false, 2);
  const capped = { ...line, qty: MAX_LINE_QTY };
  cart.add(capped);
  cart.add({ ...line, itemId: "coffee" });
  set.mockClear();
  expect(cart.addOne(line)).toBe(false);
  expect(set).not.toHaveBeenCalled();
});
