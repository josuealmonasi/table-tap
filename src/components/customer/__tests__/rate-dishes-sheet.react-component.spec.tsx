import React from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { field, nodes, resetHooks, state } from "@/lib/__tests__/s23-test-helpers";

vi.mock("react", async original => ({ ...await original<typeof React>(),
  ...await import("@/lib/__tests__/s23-test-helpers").then(h => ({ useState: h.useState, useRef: h.useRef })),
  useCallback: (fn: unknown) => fn, useEffect: () => {}, useMemo: (fn: () => unknown) => fn(),
}));
vi.mock("@/lib/i18n/context", () => ({ useT: () => (key: string) => key, useLocale: () => ({ locale: "es" }) }));
import RateDishesSheet from "@/components/customer/RateDishesSheet.react-component";
const close = vi.fn();

beforeEach(() => {
  vi.stubGlobal("React", React);
  state.values = []; state.refs = []; resetHooks();
  vi.clearAllMocks();
  vi.stubGlobal("fetch", vi.fn());
});

it("refused ratings keep the sheet open and its scores", async () => {
  state.values = [{ "o:p": 5 }, false];
  vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({ error: "Try again" }), { status: 503 }));
  const props = { open: true, dishes: [{ orderId: "o", itemId: "p", name: "Taco", emoji: "🌮" }], restaurantId: "r", onClose: close } as Parameters<typeof RateDishesSheet>[0];
  await field(RateDishesSheet(props), "children", "rating.submit").onClick();
  expect(close).not.toHaveBeenCalled(); resetHooks();
  expect(nodes(RateDishesSheet(props)).some(p => p.role === "alert")).toBe(true);
});

it("a ratings network failure is retryable, and success still closes", async () => {
  state.values = [{ "o:p": 5 }, false];
  const props = { open: true, dishes: [{ orderId: "o", itemId: "p", name: "Taco", emoji: "🌮" }], restaurantId: "r", onClose: close };
  vi.mocked(fetch).mockRejectedValueOnce(new Error("offline"));
  await field(RateDishesSheet(props), "children", "rating.submit").onClick();
  expect(close).not.toHaveBeenCalled();
  vi.mocked(fetch).mockResolvedValue(new Response("{}")); resetHooks();
  await field(RateDishesSheet(props), "children", "rating.submit").onClick();
  expect(close).toHaveBeenCalledOnce();
});
