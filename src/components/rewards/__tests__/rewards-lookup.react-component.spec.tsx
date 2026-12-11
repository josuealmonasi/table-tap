import React from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { nodes, resetHooks, state } from "@/lib/__tests__/s23-test-helpers";

const mocks = vi.hoisted(() => ({ confirm: vi.fn() }));
vi.mock("react", async original => ({ ...await original<typeof React>(),
  ...await import("@/lib/__tests__/s23-test-helpers").then(h => ({ useState: h.useState, useRef: h.useRef })),
  useCallback: (fn: unknown) => fn, useEffect: () => {}, useMemo: (fn: () => unknown) => fn(),
}));
vi.mock("@/lib/i18n/context", () => ({ useT: () => (key: string) => key, useLocale: () => ({ locale: "es" }) }));
vi.mock("@/components/ui/ConfirmDialog.react-component", () => ({ useConfirm: () => mocks.confirm }));
import RewardsLookup from "@/components/rewards/RewardsLookup.react-component";

beforeEach(() => {
  vi.stubGlobal("React", React);
  state.values = []; state.refs = []; resetHooks();
  vi.clearAllMocks();
  mocks.confirm.mockResolvedValue(false);
});

it("card removal errors render while the card is still displayed", () => {
  state.values = ["K7QM-3XW9-TB4R", { restaurant: { id: "r" }, face: { printedCode: "K7QM-3XW9-TB4R" } }, "Removal failed", false, false, null];
  expect(nodes(RewardsLookup({})).some(p => p.role === "alert" && p.children === "Removal failed")).toBe(true);
});
