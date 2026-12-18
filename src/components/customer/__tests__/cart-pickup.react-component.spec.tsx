// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { messagesFor, translate } from "@/lib/i18n";
import type { PickupState } from "@/hooks/usePickupMode";
import type { Restaurant, RestaurantTable } from "@/lib/types";

/**
 * The cart's pickup choice: offered only when the menu was told pickup is
 * open, never at a table, and once chosen it pays online only and needs a name.
 */
vi.mock("@/lib/i18n/context", () => ({
  useT: () => (key: string, vars?: Record<string, string | number>) => translate(messagesFor("es"), key, vars),
  useLocale: () => ({ locale: "es", setLocale: () => {} }),
}));
vi.mock("../CouponBox.react-component", () => ({ default: () => null }));
vi.mock("../SuggestionStrip.react-component", () => ({ default: () => null }));
vi.mock("../OrderTotals.react-component", () => ({ default: () => null }));
vi.mock("../TipPicker.react-component", () => ({ default: () => null }));
vi.mock("../PlaceIdentity.react-component", () => ({ default: () => null }));
vi.mock("../PrivacyHint.react-component", () => ({ default: () => null }));
vi.mock("../CartLineRow.react-component", () => ({ default: () => null }));

import CartScreen from "../CartScreen.react-component";

afterEach(() => vi.unstubAllGlobals());
function render(node: React.ReactElement): HTMLDivElement {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  act(() => createRoot(host).render(node));
  return host;
}

const restaurant = { id: "r", currency: "MXN", accepting_orders: true, service_enabled: false, service_pct: 0,
  tax_pct: 0, tax_show_breakdown: false, coupons_enabled: false, timezone: "America/Mexico_City" } as unknown as Restaurant;
const pickupState = (active: boolean): PickupState => ({
  offer: { prepMinutes: 20, hours: { enabled: true, rules: [{ days: [1, 2, 3, 4, 5], allDay: false, start: "12:00", end: "20:00" }] } },
  active, setActive: vi.fn(), email: "", setEmail: vi.fn(), phone: "", setPhone: vi.fn(),
});
const cart = (pickup: PickupState | null, extra: { table?: RestaurantTable | null; customerName?: string } = {}) => (
  <CartScreen restaurant={restaurant} table={extra.table ?? null} items={[{ cartId: 1, itemId: "d", name: "Taco", price: 50, qty: 1 } as never]}
    photoOf={() => null} soldOut={new Set()} subtotal={50} grossSubtotal={50} discount={0} serviceFee={0} tip={0} tipPct={0}
    tipCustom={null} total={50} coupon={null} onApplyCoupon={() => {}} onRemoveCoupon={() => {}} hints={[]} promoSavings={{}}
    orderNote="" loading={false} canCheckout onChangeNote={() => {}} customerName={extra.customerName ?? ""} onChangeTip={() => {}}
    onCustomTip={() => {}} onRemoveItem={() => {}} onChangeQty={() => {}} onEditItem={() => {}} onAddMore={() => {}}
    onCheckout={() => {}} deferredAllowed cardsEnabled pickup={pickup} />
);
const es = messagesFor("es");
const buttons = (host: HTMLElement) => [...host.querySelectorAll("button")].map(b => b.textContent ?? "");

it("offers no pickup when intake is closed, or at a table", () => {
  for (const host of [render(cart(null)), render(cart(pickupState(false), { table: { id: "t", label: "4" } as RestaurantTable }))]) {
    expect(buttons(host)).not.toContain(es.pickupOrder.pickup);
    expect(host.textContent).not.toContain(es.pickupOrder.choiceLabel);
  }
});

it("offers pickup beside ordering here when open, with ordering here chosen", () => {
  const pickup = pickupState(false);
  const host = render(cart(pickup));
  const here = [...host.querySelectorAll("button")].find(b => b.textContent === es.pickupOrder.here);
  const toPickup = [...host.querySelectorAll("button")].find(b => b.textContent === es.pickupOrder.pickup);
  expect(here?.getAttribute("aria-pressed")).toBe("true");
  expect(toPickup?.getAttribute("aria-pressed")).toBe("false");
  // Ordering here keeps the counter option.
  expect(buttons(host)).toContain(es.cart.orderCounter);
  act(() => toPickup?.click());
  expect(pickup.setActive).toHaveBeenCalledWith(true);
});

it("for pickup: hours, ETA, optional contact, the notices, card only, and a name before paying", () => {
  const host = render(cart(pickupState(true)));
  const text = host.textContent ?? "";
  expect(text).toContain(es.pickupOrder.nameLabel);
  expect(text).toContain("Horario para recoger: Lun–Vie 12:00–20:00");
  expect(text).toMatch(/Listo aproximadamente a las \d/);
  expect(text).toContain(es.pickupReady.emailLabel);
  expect(text).toContain(es.pickupReady.phoneHint);
  expect(text).toContain(es.pickupOrder.noShow);
  expect(text).toContain(es.pickupReady.privacy);
  // Prepaid online: no counter, no pay later.
  expect(buttons(host)).not.toContain(es.cart.orderCounter);
  const pay = [...host.querySelectorAll("button")].find(b => b.textContent === es.cart.proceed);
  expect(pay?.disabled).toBe(true);
  const named = render(cart(pickupState(true), { customerName: "Ana" }));
  expect([...named.querySelectorAll("button")].find(b => b.textContent === es.cart.proceed)?.disabled).toBe(false);
});
