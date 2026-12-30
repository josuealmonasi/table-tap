// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PlanLimits } from "@/lib/plan";
import type { BillingInterval } from "@/lib/plan-interval";
import { messagesFor, translate } from "@/lib/i18n";

const t = (key: string, vars?: Record<string, string | number>) => translate(messagesFor("es"), key, vars);
const confirm = vi.fn<(options: { title?: string; message?: string }) => Promise<boolean>>(async () => true);
const send = vi.fn<(url: string, init: { body: string }) => Promise<{ json: () => Promise<object> }>>(async () => ({ json: async () => ({}) }));
vi.mock("@/lib/i18n/context", () => ({ useT: () => t }));
vi.mock("@/components/ui/Toast.react-component", () => ({ useToast: () => vi.fn() }));
vi.mock("@/components/ui/ConfirmDialog.react-component", () => ({
  useConfirm: () => (options: { title?: string; message?: string }) => confirm(options),
}));
import PlanTiers from "@/components/dashboard/plan/PlanTiers.react-component";

const tier = (plan: string, monthly_price: number) =>
  ({ plan, monthly_price, list_price: monthly_price, order_fee: 0, max_tables: 15, max_staff: 10 }) as PlanLimits;

interface Props {
  subscribedPrice?: number;
  subscribedInterval?: BillingInterval;
  hasSubscription?: boolean;
  trialing?: boolean;
  foundingNumber?: number;
}

let root: Root;
let host: HTMLElement;
function render(props: Props): void {
  host = document.createElement("div");
  document.body.replaceChildren(host);
  root = createRoot(host);
  act(() => root.render(
    <PlanTiers
      current="servicio" currency="MXN" foundersTaken={3} foundingNumber={null}
      catalog={[tier("servicio", 899), tier("casa", 1499), tier("grupo", 3499)]} {...props}
    />,
  ));
}
const card = (n: number): HTMLElement => host.querySelectorAll<HTMLElement>(".tt-tier")[n];
const button = (n: number): HTMLButtonElement => card(n).querySelector("button") as HTMLButtonElement;
const year = (): HTMLElement => host.querySelectorAll<HTMLElement>('[role="radio"]')[1];
const click = async (el: HTMLElement): Promise<void> => { await act(async () => { el.click(); }); };
const sent = () => JSON.parse(send.mock.calls[0][1].body);

beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", send);
  confirm.mockClear();
  send.mockClear();
});
afterEach(() => { act(() => root.unmount()); vi.unstubAllGlobals(); });

it("shows and buys the year, and leaves Grupo quoting its month", async () => {
  render({ trialing: true });
  await click(year());
  expect(card(1).textContent).toMatch(/14,990[^/]*\/año/);
  expect(card(1).textContent).toContain("2,998");
  expect(card(2).textContent).toMatch(/3,499[^/]*\/mes/);
  await click(button(1));
  expect(sent()).toEqual({ plan: "casa", founding: true, shownCents: 1499000, interval: "year" });
  // Nothing is billed yet: Stripe's own page shows the amount.
  expect(confirm).not.toHaveBeenCalled();
});

it("asks a subscriber before their saved card is charged, and sends nothing on no", async () => {
  render({ hasSubscription: true, subscribedPrice: 899 });
  confirm.mockResolvedValueOnce(false);
  await click(year());
  await click(button(1));
  expect(confirm.mock.calls[0][0].message).toMatch(/Hoy cobramos .*14,990/);
  expect(send).not.toHaveBeenCalled();
});

it("offers a founder their own price by the year, with today's beside it", async () => {
  render({ hasSubscription: true, subscribedPrice: 699, foundingNumber: 2 });
  expect(button(0).disabled).toBe(true);
  await click(year());
  expect(button(0).textContent).toBe(t("plan.toYear"));
  expect(card(0).textContent).toContain("6,990");
  expect(card(0).querySelector("s")?.textContent).toContain("8,990");
  await click(button(0));
  expect(confirm.mock.calls[0][0].title).toBe("¿Cambiar a pago anual?");
  expect(sent()).toMatchObject({ plan: "servicio", shownCents: 699000, interval: "year" });
});

it("opens on the interval they pay, with their own plan marked", () => {
  render({ hasSubscription: true, subscribedPrice: 8990, subscribedInterval: "year" });
  expect(year().getAttribute("aria-checked")).toBe("true");
  expect(card(0).textContent).toContain("8,990");
  expect(button(0).disabled).toBe(true);
});
