import React from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { event, field, nodes, resetHooks, state } from "./s23-test-helpers";
import ModifiersEditor from "@/components/dashboard/menu/ModifiersEditor.react-component";
import CouponForm from "@/components/dashboard/promotions/CouponForm.react-component";
import QuantityForm from "@/components/dashboard/promotions/QuantityForm.react-component";
import type { Coupon } from "@/hooks/useCoupons";
import { MAX_COUPON_PERCENT } from "@/lib/coupons";
import { MAX_TIER_QTY, MAX_TIERS } from "@/lib/promotion-input";
import type { MenuItem } from "@/lib/types";
import type { PromotionWithItems } from "@/lib/promotions";

vi.mock("react", async original => ({
  ...await original<typeof React>(),
  ...await import("./s23-test-helpers").then(({ useState, useRef }) => ({ useState, useRef })),
}));
vi.mock("@/lib/i18n/context", () => ({
  useT: () => (key: string) => key, useLocale: () => ({ locale: "en" }),
}));
vi.mock("@/components/ui/Toast.react-component", () => ({ useToast: () => vi.fn() }));
vi.mock("@/hooks/useDirtyClose", () => ({ useDirtyClose: (_dirty: boolean, close: () => void) => close }));

// An add button leads with its icon, so its label is one of several children.
function labelled(root: React.ReactNode, label: string) {
  const found = nodes(root).find(p => p.children === label
    || (Array.isArray(p.children) && p.children.includes(label)));
  if (!found) throw new Error(`Missing button labelled ${label}`);
  return found;
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  state.values = [];
  state.refs = [];
  resetHooks();
});

it("explains a duplicate modifier draft and blocks both Add and Enter", () => {
  const onChange = vi.fn();
  const value = [{ label: "Spice", type: "single" as const, options: ["Mild"] }];
  const render = () => {
    resetHooks();
    return ModifiersEditor({ value, onChange });
  };
  const draft = () => field(render(), "placeholder", "menu.addOptionPlaceholder");
  draft().onChange({ target: { value: " Mild " } });
  expect(field(render(), "role", "alert").children).toBe("menu.optionAlreadyAdded");
  const add = labelled(render(), "menu.addBtn");
  expect(add.disabled).toBe(true);
  add.onClick();
  (draft().onKeyDown as React.KeyboardEventHandler)({ ...event, key: "Enter" } as React.KeyboardEvent);
  expect(onChange).not.toHaveBeenCalled();

  draft().onChange({ target: { value: "Hot" } });
  expect(labelled(render(), "menu.addBtn").disabled).toBe(false);
  labelled(render(), "menu.addBtn").onClick();
  expect(onChange).toHaveBeenCalledWith([{ ...value[0], options: ["Mild", "Hot"] }]);
});

const coupon = {
  id: "c", code: "ABC-123", kind: "percent", value: 20, active: true, max_uses: null,
  uses_count: 0, min_subtotal: 0, starts_at: "2026-10-22T18:00:00Z", ends_at: null,
  staff_only: false, created_at: "2026-10-01T00:00:00Z",
} satisfies Coupon;

it.each(["percent", "fixed"] as const)("applies the coupon ceiling only to %s values", async kind => {
  const onSave = vi.fn().mockResolvedValue(null);
  const props = { editing: { ...coupon, kind }, currency: "MXN", onSave, onClose: vi.fn() };
  const input = field(CouponForm(props), "value", "20");
  expect(input.max).toBe(kind === "percent" ? MAX_COUPON_PERCENT : undefined);
  input.onChange({ target: { value: String(MAX_COUPON_PERCENT + 1) } });
  resetHooks();
  const form = CouponForm(props);
  expect(field(form, "type", "submit").disabled).toBe(kind === "percent");
  await field(form, "tag", "form").onSubmit(event);
  if (kind === "fixed") {
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ value: MAX_COUPON_PERCENT + 1 }));
  } else {
    expect(onSave).not.toHaveBeenCalled();
    field(form, "value", String(MAX_COUPON_PERCENT + 1)).onChange({ target: { value: String(MAX_COUPON_PERCENT) } });
    resetHooks();
    await field(CouponForm(props), "tag", "form").onSubmit(event);
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ value: MAX_COUPON_PERCENT }));
  }
});

it.each(["11:59", "12:00"])("shows an inline error for an end at %s when the coupon starts at noon", async time => {
  const props = { editing: coupon, currency: "MXN", onSave: vi.fn(), onClose: vi.fn() };
  const endField = (form: React.ReactNode) => nodes(form).filter(p => p.type === "datetime-local")[1];
  endField(CouponForm(props)).onChange({ target: { value: `2026-10-22T${time}` } });
  resetHooks();
  const form = CouponForm(props);
  expect(endField(form)["aria-invalid"]).toBe(true);
  expect(field(form, "role", "alert").children).toBe("apiErr.couponDateOrder");
  expect(field(form, "type", "submit").disabled).toBe(true);
  await field(form, "tag", "form").onSubmit(event);
  expect(props.onSave).not.toHaveBeenCalled();
});

it("enforces the tier quantity and row caps, and saves at both limits", async () => {
  const initial = {
    name: "Lunch", kind: "tiered",
    tiers: Array.from({ length: MAX_TIERS - 1 }, (_, i) => ({ qty: i + 1, price: 5 })),
    items: [{ item_id: "p", qty: 1 }],
  } as PromotionWithItems;
  const props = {
    products: [{ id: "p", name: "Taco", price: 10 }] as MenuItem[],
    categories: [], currency: "MXN", saving: false, onSubmit: vi.fn(), initial,
  };
  const render = () => {
    resetHooks();
    return QuantityForm(props);
  };
  const addTier = () => labelled(render(), "promos.addTier");
  const tierFields = (label: string) => nodes(render()).filter(p => p["aria-label"] === label);
  expect(addTier().disabled).toBe(false);
  addTier().onClick();
  expect(addTier().disabled).toBe(true);
  addTier().onClick();
  expect(tierFields("promos.tierQty")).toHaveLength(MAX_TIERS);
  expect(field(render(), "children", "promos.tierCountLimit")).toBeDefined();
  expect(field(render(), "children", "promos.tierQtyLimit")).toBeDefined();

  const qty = tierFields("promos.tierQty").at(-1)!;
  expect(qty.max).toBe(MAX_TIER_QTY);
  qty.onChange({ target: { value: String(MAX_TIER_QTY + 1) } });
  tierFields("promos.tierPrice").at(-1)!.onChange({ target: { value: "5" } });
  expect(field(render(), "type", "submit").disabled).toBe(true);
  await field(render(), "tag", "form").onSubmit(event);
  expect(props.onSubmit).not.toHaveBeenCalled();

  qty.onChange({ target: { value: String(MAX_TIER_QTY) } });
  expect(field(render(), "type", "submit").disabled).toBe(false);
  await field(render(), "tag", "form").onSubmit(event);
  expect(props.onSubmit.mock.calls[0][0].tiers).toHaveLength(MAX_TIERS);
  expect(props.onSubmit.mock.calls[0][0].tiers.at(-1)).toEqual({ qty: MAX_TIER_QTY, price: 5 });
});
