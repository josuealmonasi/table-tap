import { beforeEach, expect, it, vi } from "vitest";
import { resetHooks, state } from "@/lib/__tests__/s23-test-helpers";
const mocks = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn() }));
vi.mock("react", async original => ({ ...await original<typeof import("react")>(),
  ...await import("@/lib/__tests__/s23-test-helpers").then(h => ({ useState: h.useState, useRef: h.useRef })),
  useCallback: (fn: unknown) => fn, useEffect: () => {},
}));
vi.mock("@/lib/supabase/client", () => ({ createClient: () => ({ from: mocks.from, rpc: mocks.rpc }) }));
vi.mock("@/lib/i18n/context", () => ({ useT: () => (key: string) => key }));
import { useCoupons } from "@/hooks/useCoupons";
beforeEach(() => {
  state.values = []; state.refs = []; resetHooks(); vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubGlobal("fetch", vi.fn());
});

it("failed coupon reads retain the last list and expose a retry", async () => {
  const coupons = [{ id: "c", code: "ABCD-1234" }]; let failed = false;
  const query = { select: () => query, eq: () => query, order: async () => failed ? { data: null, error: { message: "offline" } } : { data: coupons, error: null } };
  mocks.from.mockReturnValue(query); vi.mocked(fetch).mockResolvedValue(new Response("{}"));
  const hook = useCoupons("r"); await hook.remove("unused"); resetHooks(); expect(useCoupons("r").coupons).toEqual(coupons);
  failed = true; await hook.remove("unused"); resetHooks(); const again = useCoupons("r");
  expect(again.coupons).toEqual(coupons); expect(again).toHaveProperty("loadFailed", true); expect(again).toHaveProperty("reload");
});
