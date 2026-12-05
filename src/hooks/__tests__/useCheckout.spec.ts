import { beforeEach, expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({ fetch: vi.fn() }));
vi.mock("react", () => ({ useEffect: vi.fn(), useState: (v: unknown) => [v, vi.fn()], useRef: (v: unknown) => ({ current: v }), useCallback: (fn: unknown) => fn }));
vi.mock("@/lib/i18n/context", () => ({ useT: () => (k: string) => k }));
vi.mock("@/lib/usual", () => ({ rememberUsual: vi.fn() }));
vi.mock("@/lib/my-orders", () => ({ rememberMyOrder: vi.fn() }));
vi.mock("@/lib/recent-order", () => ({ rememberRecentOrder: vi.fn() }));
vi.mock("@/lib/upsell", () => ({ clearUpsell: vi.fn() }));
vi.mock("@/lib/diner-name", () => ({ rememberDinerName: vi.fn() }));
vi.mock("@/lib/diner-token", () => ({ dinerToken: () => "phone" }));
const { useCheckout } = await import("@/hooks/useCheckout");
const bodies = () => state.fetch.mock.calls.map(call => JSON.parse(call[1].body));
beforeEach(() => { state.fetch.mockReset(); vi.stubGlobal("fetch", state.fetch); });
function useMenu() {
  const input = { restaurantId: "r", table: null, orderableItems: [{ itemId: "dish", qty: 1 }],
    orderNote: "First", customerName: "", tipPct: 0, tipCustom: null, coupon: null,
    cart: { clear: vi.fn(), removeOrdered: vi.fn() }, onPlaced: vi.fn(), notify: vi.fn() };
  return { input, ...useCheckout(input as unknown as Parameters<typeof useCheckout>[0]) };
}

it("pay-later retries the frozen order after a lost or unreadable reply, then starts a new intent", async () => {
  const cart = useMenu();
  state.fetch.mockRejectedValueOnce(new Error("lost")).mockResolvedValueOnce(new Response("not JSON"))
    .mockResolvedValueOnce(Response.json({ orderId: "one", deferred: true })).mockResolvedValueOnce(Response.json({ orderId: "two", deferred: true }));
  await cart.checkout(true);
  cart.input.orderNote = "Changed";
  await cart.checkout(true); await cart.checkout(true); await cart.checkout(true);
  expect(bodies()[1]).toEqual(bodies()[0]); expect(bodies()[2]).toEqual(bodies()[0]);
  expect(bodies()[3].ref).not.toBe(bodies()[0].ref); expect(bodies()[3].note).toBe("Changed");
});

it("a server failure keeps the intent, and so does a refusal of its retry", async () => {
  // The retry's refusal can come while the first request is still on its way
  // to the writer, so it never lets the reference go on its own.
  const cart = useMenu();
  state.fetch.mockResolvedValueOnce(Response.json({ error: "unknown" }, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ error: "closed" }, { status: 409 }))
    .mockResolvedValueOnce(Response.json({ orderId: "one", deferred: true }))
    .mockResolvedValueOnce(Response.json({ orderId: "two", deferred: true }));
  await cart.checkout(true); await cart.checkout(true); await cart.checkout(true); await cart.checkout(true);
  expect(bodies()[1].ref).toBe(bodies()[0].ref); expect(bodies()[2].ref).toBe(bodies()[0].ref);
  expect(bodies()[3].ref).not.toBe(bodies()[0].ref);
});

it("a rate limit keeps the intent: a lost order is never placed twice", async () => {
  // The tenth checkout commits but its reply is lost; the retry hits the
  // table's rate limit, answered before the server looks the reference up.
  // Clearing on that 429 sent a new reference once the limit passed.
  const cart = useMenu();
  state.fetch.mockRejectedValueOnce(new Error("lost"))
    .mockResolvedValueOnce(Response.json({ error: "apiErr.tooManyAttempts" }, { status: 429 }))
    .mockResolvedValueOnce(Response.json({ error: "signed out" }, { status: 401 }))
    .mockResolvedValueOnce(Response.json({ orderId: "one", deferred: true, repeat: true }));
  await cart.checkout(true); await cart.checkout(true); await cart.checkout(true); await cart.checkout(true);
  expect(new Set(bodies().map(b => b.ref)).size).toBe(1);
});

it("card checkout carries a reference now the server keeps it, and a first refusal lets it go", async () => {
  state.fetch.mockResolvedValue(Response.json({ error: "no card" }, { status: 409 }));
  const cart = useMenu();
  await cart.checkout(false); await cart.checkout(false);
  expect(bodies()[0].ref).toEqual(expect.any(String));
  expect(bodies()[1].ref).not.toBe(bodies()[0].ref);
});

it("a lost order shows its retry screen alone, never a modal saying it failed (production, 2026-10-22)", async () => {
  // «Atención: Error de red» over a screen saying the order may already be
  // with the kitchen read as an order that had failed.
  const cart = useMenu();
  state.fetch.mockRejectedValueOnce(new Error("lost"))
    .mockResolvedValueOnce(Response.json({ error: "No pudimos crear tu pedido" }, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ error: "Esto ya se había enviado antes con otros datos" }, { status: 409 }));
  await cart.checkout(true);
  await cart.checkout(true);
  expect(cart.input.notify).not.toHaveBeenCalled();
  // A refusal says something the retry screen does not, so it still shows.
  await cart.checkout(true);
  expect(cart.input.notify).toHaveBeenCalledWith("Esto ya se había enviado antes con otros datos");
});

it("a refused first order still says why", async () => {
  const cart = useMenu();
  state.fetch.mockResolvedValueOnce(Response.json({ error: "La cocina está cerrada" }, { status: 409 }));
  await cart.checkout(true);
  expect(cart.input.notify).toHaveBeenCalledWith("La cocina está cerrada");
});

it("a card payment resends its reference after a lost reply, with the cart as it is now", async () => {
  // The first page may exist; the server finds it by the reference. A cart
  // changed meanwhile goes as it is, so the server can say it changed.
  const cart = useMenu();
  state.fetch.mockRejectedValueOnce(new Error("lost"))
    .mockResolvedValueOnce(Response.json({ url: "https://pay/one", orderId: "one" }))
    .mockResolvedValueOnce(Response.json({ url: "https://pay/two", orderId: "two" }));
  vi.stubGlobal("window", { location: { href: "" } });
  await cart.checkout(false);
  cart.input.orderNote = "Changed";
  await cart.checkout(false); await cart.checkout(false);
  const [lost, retry, next] = bodies();
  expect(lost.ref).toEqual(expect.any(String));
  expect(retry.ref).toBe(lost.ref); expect(retry.note).toBe("Changed");
  expect(next.ref).not.toBe(lost.ref);
});

it("a refusal of a card retry keeps its reference", async () => {
  const cart = useMenu();
  state.fetch.mockResolvedValueOnce(Response.json({ error: "unknown" }, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ error: "apiErr.tooManyAttempts" }, { status: 429 }))
    .mockResolvedValueOnce(Response.json({ error: "x" }, { status: 503 }));
  await cart.checkout(false); await cart.checkout(false); await cart.checkout(false);
  expect(new Set(bodies().map(b => b.ref)).size).toBe(1);
});
