import React from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { event, field, resetHooks, state } from "@/lib/__tests__/s23-test-helpers";

const mocks = vi.hoisted(() => ({ toast: vi.fn(), confirm: vi.fn() }));
vi.mock("react", async original => ({ ...await original<typeof React>(),
  ...await import("@/lib/__tests__/s23-test-helpers").then(h => ({ useState: h.useState, useRef: h.useRef })),
  useCallback: (fn: unknown) => fn, useEffect: () => {}, useMemo: (fn: () => unknown) => fn(),
}));
vi.mock("@/lib/i18n/context", () => ({ useT: () => (key: string) => key, useLocale: () => ({ locale: "es" }) }));
vi.mock("@/components/ui/Toast.react-component", () => ({ useToast: () => mocks.toast }));
vi.mock("@/components/ui/ConfirmDialog.react-component", () => ({ useConfirm: () => mocks.confirm }));
import TableRow from "@/components/dashboard/tables/TableRow.react-component";

beforeEach(() => {
  vi.stubGlobal("React", React);
  state.values = []; state.refs = []; resetHooks();
  vi.clearAllMocks();
  mocks.confirm.mockResolvedValue(false);
});

it("a refused table rename keeps the draft and never confirms", async () => {
  const props = { table: { id: "t", label: "7" }, qr: {}, status: { free: true }, currency: "MXN", onRename: vi.fn().mockResolvedValue(false), onDelete: vi.fn() } as unknown as Parameters<typeof TableRow>[0];
  state.values = [true, "8"];
  await field(TableRow(props), "tag", "form").onSubmit(event);
  resetHooks(); expect(field(TableRow(props), "open", true)).toBeDefined();
  expect(mocks.toast).not.toHaveBeenCalled();
});
