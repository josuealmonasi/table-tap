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
const { useCostsSend } = await import("@/hooks/useCostsSend");
const { refusalSettles } = await import("@/hooks/useRetryIntent");
const bodies = () => state.fetch.mock.calls.map(call => JSON.parse(call[1].body));
beforeEach(() => { state.fetch.mockReset(); vi.stubGlobal("fetch", state.fetch); });
function useMenu() {
  const input = { restaurantId: "r", table: null, orderableItems: [{ itemId: "dish", qty: 1 }],
    orderNote: "First", customerName: "", tipPct: 0, tipCustom: null, coupon: null,
    cart: { clear: vi.fn(), removeOrdered: vi.fn() }, onPlaced: vi.fn(), notify: vi.fn() };
  return { input, ...useCheckout(input as unknown as Parameters<typeof useCheckout>[0]) };
}
it("K4 pay-later retries the frozen order after a lost or unreadable reply, then starts a new intent", async () => {
  const cart = useMenu();
  state.fetch.mockRejectedValueOnce(new Error("lost")).mockResolvedValueOnce(new Response("not JSON"))
    .mockResolvedValueOnce(Response.json({ orderId: "one", deferred: true })).mockResolvedValueOnce(Response.json({ orderId: "two", deferred: true }));
  await cart.checkout(true);
  cart.input.orderNote = "Changed";
  await cart.checkout(true); await cart.checkout(true); await cart.checkout(true);
  expect(bodies()[1]).toEqual(bodies()[0]); expect(bodies()[2]).toEqual(bodies()[0]);
  expect(bodies()[3].ref).not.toBe(bodies()[0].ref); expect(bodies()[3].note).toBe("Changed");
});
it("K4 a server failure keeps the intent, and so does a refusal of its retry", async () => {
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
it("K4 a rate limit keeps the intent: a lost order is never placed twice (cross-review 1)", async () => {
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
it("a first send settles on any refusal; a retry never does on its own", () => {
  // The first send is the only request that ever carried its reference.
  for (const status of [400, 401, 402, 403, 404, 409, 410, 422, 429]) expect(refusalSettles(status), String(status)).toBe(true);
  // A timeout or a server error can arrive while the work goes on.
  for (const status of [408, 425, 500, 502, 503]) expect(refusalSettles(status), String(status)).toBe(false);
  // A retry follows a lost reply: the first request may have committed, or
  // may still commit after this refusal, even one the writer gave.
  for (const status of [400, 401, 402, 403, 404, 408, 409, 410, 422, 425, 429, 503]) {
    expect(refusalSettles(status, true), `retry ${status}`).toBe(false);
  }
});
it("K4 card checkout carries a reference now the server keeps it (paths #3), and a first refusal lets it go", async () => {
  state.fetch.mockResolvedValue(Response.json({ error: "no card" }, { status: 409 }));
  const cart = useMenu();
  await cart.checkout(false); await cart.checkout(false);
  expect(bodies()[0].ref).toEqual(expect.any(String));
  expect(bodies()[1].ref).not.toBe(bodies()[0].ref);
});
it.each(["purchases", "waste"])("K6 %s keeps its frozen request through a network or server failure", async path => {
  const send = useCostsSend(true);
  state.fetch.mockRejectedValueOnce(new Error("lost")).mockResolvedValueOnce(Response.json({ error: "retry" }, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ ok: true, id: "saved" })).mockResolvedValueOnce(Response.json({ ok: true, id: "next" }));
  for (const quantity of [1, 2, 3, 4]) await send(`/api/costs/${path}`, "POST", { quantity });
  expect(bodies()[1]).toEqual(bodies()[0]); expect(bodies()[2]).toEqual(bodies()[0]);
  expect(bodies()[3].quantity).toBe(4); expect(bodies()[3].ref).not.toBe(bodies()[0].ref);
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
it("paths #3: a card payment resends its reference after a lost reply, with the cart as it is now", async () => {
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
it("paths #3: a refusal of a card retry keeps its reference", async () => {
  const cart = useMenu();
  state.fetch.mockResolvedValueOnce(Response.json({ error: "unknown" }, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ error: "apiErr.tooManyAttempts" }, { status: 429 }))
    .mockResolvedValueOnce(Response.json({ error: "x" }, { status: 503 }));
  await cart.checkout(false); await cart.checkout(false); await cart.checkout(false);
  expect(new Set(bodies().map(b => b.ref)).size).toBe(1);
});
