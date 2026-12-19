import React from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { field, resetHooks, state } from "@/lib/__tests__/s23-test-helpers";

vi.mock("react", async original => ({ ...await original<typeof React>(),
  ...await import("@/lib/__tests__/s23-test-helpers").then(h => ({ useState: h.useState, useRef: h.useRef })),
  useCallback: (fn: unknown) => fn, useEffect: () => {}, useMemo: (fn: () => unknown) => fn(),
}));
vi.mock("@/lib/i18n/context", () => ({ useT: () => (key: string) => key, useLocale: () => ({ locale: "es" }) }));
import PosAsk from "@/components/dashboard/pos/PosAsk.react-component";

beforeEach(() => {
  vi.stubGlobal("React", React);
  state.values = []; state.refs = []; resetHooks();
});

it("POS fields cap the name and kitchen note at the shared limits", () => {
  const props = { details: { customerName: "Ana", note: "No onion", setCustomerName: vi.fn(), setNote: vi.fn() } };
  // PosAsk's details hook is supplied by its parent.
  const form = PosAsk({ ...props, d: props.details, open: true, busy: false, currency: "MXN" } as unknown as Parameters<typeof PosAsk>[0]);
  expect(field(form, "value", "Ana").maxLength).toBe(40);
  expect(field(form, "value", "No onion").maxLength).toBe(150);
});
