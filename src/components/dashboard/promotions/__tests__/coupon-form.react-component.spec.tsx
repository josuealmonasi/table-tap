import React from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { event, field, nodes, resetHooks, state } from "@/lib/__tests__/s23-test-helpers";

const mocks = vi.hoisted(() => ({ toast: vi.fn() }));
vi.mock("react", async original => ({ ...await original<typeof React>(),
  ...await import("@/lib/__tests__/s23-test-helpers").then(h => ({ useState: h.useState, useRef: h.useRef })),
  useCallback: (fn: unknown) => fn, useEffect: () => {}, useMemo: (fn: () => unknown) => fn(),
}));
vi.mock("@/lib/i18n/context", () => ({ useT: () => (key: string) => key, useLocale: () => ({ locale: "es" }) }));
import type { Coupon } from "@/hooks/useCoupons";
vi.mock("@/components/ui/Toast.react-component", () => ({ useToast: () => mocks.toast }));
import CouponForm from "@/components/dashboard/promotions/CouponForm.react-component";
const close = vi.fn();
const coupon = { id: "c", code: "ABCD-1234", kind: "percent", value: 20, min_subtotal: 0,
  max_uses: null, starts_at: "2026-10-22T18:00:00Z", ends_at: null } as Coupon;

beforeEach(() => {
  vi.stubGlobal("React", React);
  state.values = []; state.refs = []; resetHooks();
  vi.clearAllMocks();
});

it("editing shows the printed code as text and offers no Generate", () => {
  const form = CouponForm({ editing: coupon, currency: "MXN", onClose: close, onSave: vi.fn() });
  expect(field(form, "tag", "code").children).toBe(coupon.code);
  expect(nodes(form).some(p => p["aria-label"] === "coupons.code")).toBe(false);
  expect(nodes(form).some(p => p.children === "coupons.generate")).toBe(false);
});

it("a saved 18:00Z coupon opens at noon in the restaurant zone", () => {
  const form = CouponForm({ editing: coupon, currency: "MXN", onClose: close, onSave: vi.fn() });
  expect(nodes(form).some(p => p.type === "datetime-local" && p.value === "2026-10-22T12:00")).toBe(true);
});

it("changed coupon wall time submits an explicit offset", async () => {
  const save = vi.fn().mockResolvedValue(null);
  const props = { editing: coupon, currency: "MXN", timeZone: "America/Mexico_City", onClose: close, onSave: save };
  const form = CouponForm(props);
  field(form, "value", "2026-10-22T12:00").onChange({ target: { value: "2026-10-22T13:00" } });
  resetHooks(); await field(CouponForm(props), "tag", "form").onSubmit(event);
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ startsAt: "2026-10-22T13:00:00-06:00" }));
});
