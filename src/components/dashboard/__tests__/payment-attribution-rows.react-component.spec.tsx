// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { messagesFor, translate } from "@/lib/i18n";
import { attributionEntryProblem, attributionGap, overCapacity } from "@/lib/payment-attribution-rules";

const state = vi.hoisted(() => ({ locale: "en" as "en" | "es" }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/lib/i18n/context", () => ({
  useT: () => (key: string, vars?: Record<string, string | number>) => translate(messagesFor(state.locale), key, vars),
  useLocale: () => ({ locale: state.locale }),
}));
vi.mock("@/components/ui/Toast.react-component", () => ({ useToast: () => vi.fn() }));
vi.mock("@/components/ui/Modal.react-component", () => ({ Modal: ({ open, children }: { open: boolean; children: React.ReactNode }) => open ? <div role="dialog">{children}</div> : null }));
import PaymentAttribution from "../PaymentAttribution.react-component";

let host: HTMLDivElement, root: Root;
const t = (key: string) => translate(messagesFor(state.locale), key);
const assign = () => [...host.querySelectorAll("[role=dialog] button")].find(b => b.textContent === t("attribution.assign")) as HTMLButtonElement;
const type = async (input: HTMLInputElement, value: string) => {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => { setter.call(input, value); input.dispatchEvent(new Event("input", { bubbles: true })); });
};
async function openReceipt(): Promise<HTMLInputElement[]> {
  await act(async () => root.render(<PaymentAttribution timeZone="UTC" receipts={[
    { id: "receipt-1", amount: 100, tip: 10, currency: "MXN", created_at: "2026-01-01T12:00:00Z" },
  ]} />));
  await act(async () => (host.querySelector("button") as HTMLButtonElement).click());
  return [...host.querySelectorAll<HTMLInputElement>("[role=dialog] input")];
}
beforeEach(() => {
  vi.stubGlobal("React", React); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); state.locale = "en";
  host = document.createElement("div"); root = createRoot(host);
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({
    remaining: { amount: 100, tip: 10 },
    canMarkBreakdownUnknown: true,
    orders: [
      { id: "order-1", total: 100, capacity: 100, currency: "MXN", status: "delivered", table_label: "Mesa 1",
        componentCapacity: { principal: 90, tip: 10, breakdown_unknown: false } },
      { id: "order-2", total: 80, capacity: 30, currency: "MXN", status: "delivered", table_label: "Mesa 2",
        componentCapacity: { principal: 27, tip: 3, breakdown_unknown: false } },
      { id: "order-3", total: 50, capacity: 0, currency: "MXN", status: "delivered", table_label: "Mesa 3" },
    ],
  }) }));
});

it.each([["tip", 100, 0], ["principal", 89, 20]])("blocks Assign when the receipt fits gross capacity but exceeds %s capacity", async (component, principal, tipCapacity) => {
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({
    remaining: { amount: 100, tip: 10 }, canMarkBreakdownUnknown: true,
    orders: [{ id: "order-1", total: 100, capacity: 100, currency: "MXN", status: "delivered",
      componentCapacity: { principal, tip: tipCapacity, breakdown_unknown: false } }],
  }));
  const [evidence, unknown, amount, tip] = await openReceipt();
  await type(evidence, "RECIBO-12345"); await type(amount, "100"); await type(tip, "10");
  expect(assign().disabled).toBe(true);
  const message = component === "tip" ? "overTipCapacity" : "overPrincipalCapacity";
  expect(host.querySelector("[role=alert]")?.textContent).toContain(t(`attribution.problem.${message}`).split("{")[0]);
  await act(async () => unknown.click());
  expect(assign().disabled).toBe(false);
});
afterEach(async () => { await act(async () => root.unmount()); vi.unstubAllGlobals(); });

it.each(["en", "es"] as const)("keeps Assign off until one order has an amount, and names a tip above its row (%s)", async locale => {
  state.locale = locale;
  const [evidence, , amount, tip] = await openReceipt();
  await type(evidence, "RECIBO-12345");
  expect(assign().disabled).toBe(true);
  expect(host.textContent).toContain(t("attribution.needOne"));

  await type(amount, "50"); await type(tip, "60");
  expect(assign().disabled).toBe(true);
  expect(host.textContent).toContain(t("attribution.problem.tipOverAmount"));

  await type(amount, "100"); await type(tip, "10");
  expect(assign().disabled).toBe(false);
  expect(host.querySelector(".tt-field-error")).toBeNull();
});

// sweep-live 10: SQL takes the whole remaining receipt and no order past what
// it can still take; the form used to offer Assign for anything less.
it.each(["en", "es"] as const)("keeps Assign off until the rows make the whole receipt, and names an order over its room (%s)", async locale => {
  state.locale = locale;
  const [evidence, , amount, tip, amount2, tip2] = await openReceipt();
  expect(host.textContent, "an order with no room left is not offered").not.toContain("Mesa 3");
  await type(evidence, "RECIBO-12345");
  await type(amount, "60"); await type(tip, "6");
  expect(assign().disabled).toBe(true);
  expect(host.textContent).toContain(translate(messagesFor(locale), "attribution.mustTotal", {
    amount: "$100.00", tip: "$10.00", typed: "$60.00", typedTip: "$6.00" }).split("$")[0]);

  await type(amount2, "40"); await type(tip2, "4");
  expect(assign().disabled, "Mesa 2 can take only 30").toBe(true);
  expect(host.textContent).toContain(t("attribution.problem.overCapacity").split("{")[0]);

  await type(amount, "70"); await type(tip, "7"); await type(amount2, "30"); await type(tip2, "3");
  expect(assign().disabled).toBe(false);
  expect(host.querySelector(".tt-field-error")).toBeNull();
});

it("adds up in cents, so 0.1 + 0.2 makes 0.3", () => {
  expect(attributionGap([{ orderId: "a", amount: 0.1, tip: 0 }, { orderId: "b", amount: 0.2, tip: 0 }], { amount: 0.3, tip: 0 }))
    .toEqual({ amount: 0, tip: 0 });
  expect(overCapacity(30.001, 30)).toBe(false);
  expect(overCapacity(30.01, 30)).toBe(true);
});

it("does not drop a tip typed on a row with no amount", async () => {
  const [evidence, , , tip] = await openReceipt();
  await type(evidence, "RECIBO-12345"); await type(tip, "5");
  expect(assign().disabled).toBe(true);
  expect(host.textContent).toContain(t("attribution.problem.amount"));
});

it("agrees with the route's row rule", () => {
  expect(attributionEntryProblem({ amount: 0, tip: 0 })).toBe("amount");
  expect(attributionEntryProblem({ amount: 10, tip: -1 })).toBe("tip");
  expect(attributionEntryProblem({ amount: 10, tip: 10.01 })).toBe("tipOverAmount");
  expect(attributionEntryProblem({ amount: 10, tip: 10 })).toBeNull();
});
