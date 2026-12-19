import { beforeEach, expect, it, vi } from "vitest";
import { resetHooks, state } from "@/lib/__tests__/s23-test-helpers";
vi.mock("react", async original => ({ ...await original<typeof import("react")>(),
  ...await import("@/lib/__tests__/s23-test-helpers").then(h => ({ useState: h.useState, useRef: h.useRef })),
  useCallback: (fn: unknown) => fn, useEffect: () => {},
}));
vi.mock("swr", () => ({ default: () => ({ data: { split: { id: "s", status: "proposed" }, diner: "d" }, mutate: async () => {} }) }));
vi.mock("@/lib/i18n/context", () => ({ useT: () => (key: string) => key }));
import { useSplit } from "@/hooks/useSplit";
beforeEach(() => {
  state.values = []; state.refs = []; resetHooks(); vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubGlobal("fetch", vi.fn());
});

it.each(["refusal", "network"])("split %s leaves a visible error and the last split", async kind => {
  state.values = [false, null];
  if (kind === "refusal") vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({ error: "Try later" }), { status: 429 }));
  else vi.mocked(fetch).mockRejectedValue(new Error("offline"));
  await expect(useSplit("r", "t", "s", false).join()).resolves.toBeUndefined(); resetHooks();
  const again = useSplit("r", "t", "s", false);
  expect(again).toHaveProperty("error", kind === "refusal" ? "Try later" : "done.networkError");
  expect(again.split).toMatchObject({ id: "s" });
});

it("a refused cancellation keeps the start reference for a retry", async () => {
  vi.mocked(fetch).mockResolvedValueOnce(new Response("{}"))
    .mockResolvedValueOnce(new Response('{"error":"Try later"}', { status: 409 }))
    .mockResolvedValueOnce(new Response("{}"));
  const hook = useSplit("r", "t", "s", false);
  await hook.propose(2);
  await hook.cancel();
  await hook.propose(2);
  const calls = vi.mocked(fetch).mock.calls;
  expect(JSON.parse(calls[2][1]!.body as string).ref).toBe(JSON.parse(calls[0][1]!.body as string).ref);
});
