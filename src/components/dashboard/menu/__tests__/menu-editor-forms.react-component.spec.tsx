import React from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { event, field, nodes, resetHooks, state } from "@/lib/__tests__/s23-test-helpers";

const mocks = vi.hoisted(() => ({ toast: vi.fn() }));
vi.mock("react", async original => ({ ...await original<typeof React>(),
  ...await import("@/lib/__tests__/s23-test-helpers").then(h => ({ useState: h.useState, useRef: h.useRef })),
  useCallback: (fn: unknown) => fn, useEffect: () => {}, useMemo: (fn: () => unknown) => fn(),
}));
vi.mock("@/lib/i18n/context", () => ({ useT: () => (key: string) => key, useLocale: () => ({ locale: "es" }) }));
vi.mock("@/components/ui/Toast.react-component", () => ({ useToast: () => mocks.toast }));
import AddSectionForm from "@/components/dashboard/menu/AddSectionForm.react-component";
import AddonsPanel from "@/components/dashboard/menu/AddonsPanel.react-component";
import AddonForm from "@/components/dashboard/menu/AddonForm.react-component";
import ScheduleDialog from "@/components/dashboard/menu/ScheduleDialog.react-component";
import type { ReactNode } from "react";
const close = vi.fn();

beforeEach(() => {
  vi.stubGlobal("React", React);
  state.values = []; state.refs = []; resetHooks();
  vi.clearAllMocks();
});

it("a refused section keeps its name and dialog without a success toast", async () => {
  state.values = ["Desserts"];
  const props = { onAdd: vi.fn().mockResolvedValue(undefined) };
  const root = AddSectionForm(props);
  const renderForm = (root.props as { children: (close: () => void) => ReactNode }).children;
  await field(renderForm(close), "tag", "form").onSubmit(event);
  expect(close).not.toHaveBeenCalled(); expect(mocks.toast).not.toHaveBeenCalled();
  expect(state.values[0]).toBe("Desserts");
});

it("a refused extra edit and schedule save keep their dialogs open", async () => {
  state.values = ["extra", false];
  const props = { addons: [{ id: "extra", name: "Cheese", price: 10 }], currency: "MXN", onAdd: vi.fn(), onUpdate: vi.fn().mockResolvedValue(false), onDelete: vi.fn(), onMove: vi.fn(), onToggleAvailable: vi.fn() } as unknown as Parameters<typeof AddonsPanel>[0];
  const form = nodes(AddonsPanel(props)).find(p => p.tag === AddonForm && p.initial)!;
  await (form.onSubmit as unknown as (input: object) => Promise<void>)({ name: "Cheese", price: 15 });
  expect(state.values[0]).toBe("extra");
  state.values = []; state.refs = []; resetHooks();
  const schedule = ScheduleDialog({ open: true, menuName: "Lunch", onClose: close, onSave: vi.fn().mockResolvedValue(false) });
  await field(schedule, "children", "promos.saveChanges").onClick();
  expect(close).not.toHaveBeenCalled();
});
