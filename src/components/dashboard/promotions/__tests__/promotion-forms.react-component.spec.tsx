import React from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { event, field, resetHooks, state } from "@/lib/__tests__/s23-test-helpers";

vi.mock("react", async original => ({ ...await original<typeof React>(),
  ...await import("@/lib/__tests__/s23-test-helpers").then(h => ({ useState: h.useState, useRef: h.useRef })),
  useCallback: (fn: unknown) => fn, useEffect: () => {}, useMemo: (fn: () => unknown) => fn(),
}));
vi.mock("@/lib/i18n/context", () => ({ useT: () => (key: string) => key, useLocale: () => ({ locale: "es" }) }));
vi.mock("@/hooks/useDirtyClose", () => ({ useDirtyClose: (_dirty: boolean, close: () => void) => close }));
import ComboForm from "@/components/dashboard/promotions/ComboForm.react-component";
import QuantityForm from "@/components/dashboard/promotions/QuantityForm.react-component";

beforeEach(() => {
  vi.stubGlobal("React", React);
  state.values = []; state.refs = []; resetHooks();
});

it("rejected combo and quantity saves retain their drafts", async () => {
  for (const Form of [ComboForm, QuantityForm]) {
    state.values = []; state.refs = []; resetHooks();
    const props = { products: [], categories: [], currency: "MXN", saving: false, onSubmit: vi.fn().mockResolvedValue(false) };
    field(Form(props), "placeholder", Form === ComboForm ? "promos.namePlaceholder" : "promos.dealNamePlaceholder").onChange({ target: { value: "Lunch" } });
    resetHooks(); await field(Form(props), "tag", "form").onSubmit(event);
    resetHooks(); expect(field(Form(props), "value", "Lunch")).toBeDefined();
  }
});
