import { beforeEach, expect, it, vi } from "vitest";

/**
 * Order ahead's checkout request: what `POST /api/checkout` reads for a
 * pickup (`fulfilment`, `pickup`), always a card payment, and the contact
 * kept to the request — never stored on the phone or put in the address.
 */
const state = vi.hoisted(() => ({ fetch: vi.fn(), rememberName: vi.fn(), stored: [] as unknown[] }));
vi.mock("react", () => ({ useEffect: vi.fn(), useState: (v: unknown) => [v, vi.fn()], useRef: (v: unknown) => ({ current: v }), useCallback: (fn: unknown) => fn }));
vi.mock("@/lib/i18n/context", () => ({ useT: () => (k: string) => k }));
vi.mock("@/lib/usual", () => ({ rememberUsual: (...a: unknown[]) => state.stored.push(a) }));
vi.mock("@/lib/my-orders", () => ({ rememberMyOrder: (...a: unknown[]) => state.stored.push(a) }));
vi.mock("@/lib/recent-order", () => ({ rememberRecentOrder: (...a: unknown[]) => state.stored.push(a) }));
vi.mock("@/lib/card-checkout-lines", () => ({ rememberCardLines: (...a: unknown[]) => state.stored.push(a) }));
vi.mock("@/lib/upsell", () => ({ clearUpsell: vi.fn() }));
vi.mock("@/lib/diner-name", () => ({ rememberDinerName: state.rememberName }));
vi.mock("@/lib/diner-token", () => ({ dinerToken: () => "phone" }));
const { useCheckout } = await import("@/hooks/useCheckout");

const bodies = () => state.fetch.mock.calls.map(call => JSON.parse(call[1].body));
beforeEach(() => {
  state.fetch.mockReset(); state.rememberName.mockReset(); state.stored.length = 0;
  vi.stubGlobal("fetch", state.fetch);
  vi.stubGlobal("window", { location: { href: "" } });
});
function useCart(pickup: { email: string; phone: string } | null, customerName = "  Ana  ") {
  const input = { restaurantId: "r", table: null, orderableItems: [{ itemId: "dish", qty: 1 }],
    orderNote: "", customerName, pickup, tipPct: 0, tipCustom: null, coupon: null,
    cart: { clear: vi.fn(), removeOrdered: vi.fn() }, onPlaced: vi.fn(), notify: vi.fn() };
  return { input, ...useCheckout(input as unknown as Parameters<typeof useCheckout>[0]) };
}

it("sends what the checkout route reads for a pickup: the mode, who collects it, no table, paid now", async () => {
  state.fetch.mockResolvedValue(Response.json({ url: "https://pay/one", orderId: "one" }));
  const cart = useCart({ email: " ana@example.com ", phone: "" });
  // Even the pay-later button's call is a card payment for a pickup.
  await cart.checkout(true);
  const [body] = bodies();
  expect(body).toMatchObject({ fulfilment: "pickup", pickup: { name: "Ana", email: "ana@example.com" }, tableId: null, payLater: false });
  expect(body.pickup).not.toHaveProperty("phone");
  expect(body).not.toHaveProperty("customerName");
  expect(body.ref).toEqual(expect.any(String));
  expect(window.location.href).toBe("https://pay/one");
});

it("keeps the contact out of the phone's storage and the address", async () => {
  state.fetch.mockResolvedValue(Response.json({ url: "https://pay/one?x=1", orderId: "one" }));
  const cart = useCart({ email: "ana@example.com", phone: "5512345678" });
  await cart.checkout(false);
  // The name is kept, as a counter order keeps it, so a return from Stripe finds it.
  expect(state.rememberName).toHaveBeenCalledWith("r", "Ana");
  const kept = JSON.stringify([state.stored, state.rememberName.mock.calls, window.location.href]);
  expect(kept).not.toContain("ana@example.com");
  expect(kept).not.toContain("5512345678");
});

it("leaves an ordinary counter order as it was", async () => {
  state.fetch.mockResolvedValue(Response.json({ url: "https://pay/one", orderId: "one" }));
  await useCart(null, "Ana").checkout(false);
  const [body] = bodies();
  expect(body).not.toHaveProperty("fulfilment");
  expect(body).not.toHaveProperty("pickup");
  expect(body.customerName).toBe("Ana");
});
