import React from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { field, nodes, resetHooks, state } from "@/lib/__tests__/s23-test-helpers";

const mocks = vi.hoisted(() => ({ toast: vi.fn() }));
vi.mock("react", async original => ({ ...await original<typeof React>(),
  ...await import("@/lib/__tests__/s23-test-helpers").then(h => ({ useState: h.useState, useRef: h.useRef })),
  useCallback: (fn: unknown) => fn, useEffect: () => {}, useMemo: (fn: () => unknown) => fn(),
}));
vi.mock("@/lib/i18n/context", () => ({ useT: () => (key: string) => key, useLocale: () => ({ locale: "es" }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/hooks/useCouponOptions", () => ({ useCouponOptions: () => [] }));
vi.mock("@/components/ui/Toast.react-component", () => ({ useToast: () => mocks.toast }));
import BillApprovals from "@/components/dashboard/BillApprovals.react-component";
import BillDiscountDialog from "@/components/dashboard/BillDiscountDialog.react-component";
import WriteOffDialog from "@/components/dashboard/WriteOffDialog.react-component";
const close = vi.fn();

beforeEach(() => {
  vi.stubGlobal("React", React);
  state.values = []; state.refs = []; resetHooks();
  vi.clearAllMocks();
  vi.stubGlobal("fetch", vi.fn());
});

it("a refused write-off is visible inside the active write-off dialog", async () => {
  state.values = ["", true, false, null];
  const props = { open: true, bill: { orderIds: ["o"], total: 100, currency: "MXN" }, currency: "MXN", canApprove: true, onClose: close, onApplied: vi.fn() } as unknown as Parameters<typeof BillDiscountDialog>[0];
  vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({ error: "Refused" }), { status: 409 }));
  let dialog = field(BillDiscountDialog(props), "tag", WriteOffDialog);
  await (dialog.onSubmit as unknown as (reason: string, note: string) => Promise<void>)("walkout", "");
  resetHooks(); dialog = field(BillDiscountDialog(props), "tag", WriteOffDialog);
  expect(dialog.error).toBe("Refused");
});

it("both approval handlers catch network errors and explain them", async () => {
  const props = { requests: [{ id: "d", amount: 100, code: "CODE", table_label: "1", requested_by: "waiter" }], writeOffs: [{ id: "w", amount: 100, reason: "walkout", note: null, table_label: "1", requested_by: "waiter" }], currency: "MXN" };
  vi.mocked(fetch).mockRejectedValue(new Error("offline"));
  const buttons = nodes(BillApprovals(props)).filter(p => p.tag === "button");
  for (const button of buttons) await expect(Promise.resolve(button.onClick())).resolves.toBeUndefined();
  expect(mocks.toast).toHaveBeenCalledWith("done.networkError", "error");
});
