import { beforeEach, expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({ toast: vi.fn() }));
vi.mock("react", () => ({ useState: (value: unknown) => [value, vi.fn()] }));
vi.mock("@/lib/i18n/context", () => ({ useT: () => (key: string) => key }));
vi.mock("@/components/ui/Toast.react-component", () => ({ useToast: () => state.toast }));
vi.mock("@/hooks/useReceiptOffer", () => ({ rememberSettling: vi.fn() }));
import { useBillPayment } from "../useBillPayment";
beforeEach(() => { vi.clearAllMocks(); });
it.each(["taken", "paid", "reserved", "below_minimum", "stale", "frozen", "split"])("shows the route's %s sentence without changing its payment", async code => {
  const error = `Translated ${code}`;
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, json: async () => ({ code, error }) }));
  const h = useBillPayment("restaurant", "table", "session");
  await h.paySlots({ splitId: "split", revision: 4, slots: [1, 2], expectedCents: 1101, tipCents: 100 });
  expect(state.toast).toHaveBeenCalledWith(error, "error");
  expect(JSON.parse(vi.mocked(fetch).mock.calls[0][1]!.body as string)).toEqual({
    splitId: "split", revision: 4, slots: [1, 2], expectedCents: 1101, tipCents: 100,
    restaurantId: "restaurant", tableId: "table", sessionId: "session",
  });
  vi.unstubAllGlobals();
});
it("keeps model-1's own-order and tip payment body", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, json: async () => ({ error: "old refusal" }) }));
  await useBillPayment("restaurant", "table", "session").payShare({ splitId: "old", diner: "member", ownOrderIds: ["later-order"], tipPct: 10 });
  expect(JSON.parse(vi.mocked(fetch).mock.calls[0][1]!.body as string)).toEqual({ splitId: "old", diner: "member", ownOrderIds: ["later-order"], tipPct: 10,
    restaurantId: "restaurant", tableId: "table", sessionId: "session" });
  vi.unstubAllGlobals();
});
it("sends slot percentage choices without converting them to a trusted exact tip", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, json: async () => ({ error: "refused" }) }));
  await useBillPayment("restaurant", "table", "session").paySlots({ splitId: "s", revision: 1, slots: [0], expectedCents: 6000, tipPct: 15 });
  const body = JSON.parse(vi.mocked(fetch).mock.calls[0][1]!.body as string);
  expect(body).toMatchObject({ tipPct: 15, expectedCents: 6000 });
  expect(body).not.toHaveProperty("tipCents");
  vi.unstubAllGlobals();
});

it.each([0, 5.25])("sends the legacy share's exact %s tip without its earlier preset", async tipAmount => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, json: async () => ({ error: "refused" }) }));
  await useBillPayment("restaurant", "table", "session").payShare({
    splitId: "old", diner: "member", ownOrderIds: [], tipPct: 15, tipAmount,
  });
  const body = JSON.parse(vi.mocked(fetch).mock.calls[0][1]!.body as string);
  expect(body).toMatchObject({ splitId: "old", tipAmount });
  expect(body).not.toHaveProperty("tipPct");
  vi.unstubAllGlobals();
});
