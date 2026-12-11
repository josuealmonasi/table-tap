import React from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { field, resetHooks, state } from "@/lib/__tests__/s23-test-helpers";

vi.mock("react", async original => ({ ...await original<typeof React>(),
  ...await import("@/lib/__tests__/s23-test-helpers").then(h => ({ useState: h.useState, useRef: h.useRef })),
  useCallback: (fn: unknown) => fn, useEffect: () => {}, useMemo: (fn: () => unknown) => fn(),
}));
vi.mock("@/lib/i18n/context", () => ({ useT: () => (key: string) => key, useLocale: () => ({ locale: "es" }) }));
import TipPicker from "@/components/customer/TipPicker.react-component";

beforeEach(() => {
  vi.stubGlobal("React", React);
  state.values = []; state.refs = []; resetHooks();
});

it("a custom tip accepts cents", () => {
  const form = TipPicker({ currency: "MXN", tipPct: 0, tipCustom: null, maxTip: 100, onPresetTip: vi.fn(), onCustomTip: vi.fn() });
  expect(field(form, "inputMode", "decimal").step).toBe("0.01");
});

it("a negative custom tip is refused in our own words, never the browser's", () => {
  const onCustomTip = vi.fn();
  const props = { currency: "MXN", tipPct: 0, tipCustom: null, maxTip: 100, onPresetTip: vi.fn(), onCustomTip };
  state.values = [true, "-5"];
  const tree = TipPicker(props);
  const form = field(tree, "tag", "form");
  expect(form.noValidate).toBe(true);
  expect(field(tree, "inputMode", "decimal").min).toBeUndefined();
  expect(JSON.stringify(tree)).toContain("tip.negative");
  form.onSubmit({ preventDefault: () => {} });
  expect(onCustomTip).not.toHaveBeenCalled();
});
