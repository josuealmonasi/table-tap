import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn(), toast: vi.fn(), reload: vi.fn() }));
import { makeWriter } from "@/hooks/menu-editor/writer";
import { addonActions } from "@/hooks/menu-editor/addons";
import type { EditorContext } from "@/hooks/menu-editor/types";
beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubGlobal("fetch", vi.fn());
});

it("the menu writer reports a refused write as failure", async () => {
  const writer = makeWriter({ supabase: { from: mocks.from } as unknown as EditorContext["supabase"], toast: mocks.toast, t: k => k, reload: mocks.reload });
  expect(await writer.run("write.updateExtra", Promise.resolve({ error: { message: "refused" } }), "done.extraUpdated")).toBe(false);
  expect(mocks.toast).not.toHaveBeenCalledWith("done.extraUpdated");
});

it("replacing extras uses one transaction and propagates its refusal", async () => {
  const query = { delete: () => query, eq: () => query, then: (resolve: (value: unknown) => unknown) => Promise.resolve({ error: { message: "refused" } }).then(resolve) };
  mocks.from.mockReturnValue(query); mocks.rpc.mockResolvedValue({ error: { message: "refused" } });
  vi.mocked(fetch).mockResolvedValue(new Response("{}", { status: 503 }));
  const ctx = { ready: async () => true, restaurantId: "r", supabase: { from: mocks.from, rpc: mocks.rpc }, w: { reportError: () => false }, reload: mocks.reload } as unknown as EditorContext;
  await expect(addonActions(ctx).setProductAddons("dish", ["extra"])).rejects.toThrow();
  expect(mocks.from).not.toHaveBeenCalled();
  expect(fetch).toHaveBeenCalledWith("/api/products", expect.objectContaining({ method: "PATCH" }));
});
