// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { tableBill } from "@/lib/table-bill";
import type { Order, Restaurant } from "@/lib/types";

const deviceCard = vi.hoisted(() => ({ value: null as { saved: true } | { code: string } | null }));
const card = vi.hoisted(() => ({ payOnline: vi.fn(), payAtTable: vi.fn() }));
const t = vi.hoisted(() => (key: string, values?: Record<string, string>) =>
  values ? `${key} ${Object.values(values).join(" ")}` : key);
vi.mock("@/lib/i18n/context", () => ({ useT: () => t }));
vi.mock("@/components/ui/Toast.react-component", () => ({ useToast: () => vi.fn() }));
vi.mock("@/components/dashboard/QrScanner.react-component", () => ({ default: () => null }));
vi.mock("@/lib/loyalty/device", () => ({ readDeviceCard: () => deviceCard.value }));
vi.mock("@/hooks/useSplit", () => ({ useSplit: () => ({ ready: true, split: null, diner: "member" }) }));
vi.mock("@/hooks/useBillPayment", () => ({ useBillPayment: () => ({ busy: false, called: false, ...card }) }));
vi.mock("../DeviceBillCard.react-component", () => ({ default: () => null }));
// The windows are the real ones: the payment once lived inside the bill's and
// vanished with it, behind a test double that always showed its children.
import BillSheet from "../BillSheet.react-component";

const KEY = "tt-saldo-pay:restaurant:table";
const CODE = "K7QM3XW9TB4R";
const order = { id: "order-1", currency: "MXN", total: 100, paid: false, status: "received", items: [] } as unknown as Order;
const second = { ...order, id: "order-2", total: 23.45 } as Order;
const settled = vi.fn();
let root: Root;
let host: HTMLDivElement;

const button = (name: string) => [...document.querySelectorAll("button")].find(item => item.textContent?.startsWith(name));
const click = async (name: string) => act(async () => { button(name)!.click(); });
const show = async (orders: Order[] = [order, second]) => act(async () => root.render(
  <BillSheet open onClose={vi.fn()} bill={tableBill(orders, [])} canOfferSaldo onSaldoSettled={settled}
    restaurant={{ id: "restaurant", currency: "MXN", cards_enabled: true } as Restaurant}
    tableId="table" sessionId="session" tableLabel="1" photoOf={() => null} />));
const typeCode = async () => act(async () => {
  const input = document.querySelector<HTMLInputElement>("#customer-saldo-code")!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "K7QM-3XW9-TB4R");
  input.dispatchEvent(new Event("input", { bubbles: true }));
});
const answers = (...list: [number, object][]) => {
  const fetcher = vi.fn();
  for (const [status, body] of list) fetcher.mockResolvedValueOnce({ status, ok: status < 300, json: async () => body });
  vi.stubGlobal("fetch", fetcher);
  return fetcher;
};
const sent = (fetcher: ReturnType<typeof vi.fn>, call: number) => JSON.parse(fetcher.mock.calls[call][1].body as string);

beforeEach(async () => {
  vi.stubGlobal("React", React); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear(); vi.clearAllMocks(); deviceCard.value = null;
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  await show();
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

it("opens its own window from the bill, and comes back to it", async () => {
  await click("customerSaldo.action");
  expect(document.querySelector("#customer-saldo-code")).not.toBeNull();
  expect(document.body.textContent).toContain("123.45");
  expect(button("bill.payNow")).toBeUndefined();
});

it("sends the amount shown once for two taps, and keeps nothing after the answer", async () => {
  const fetcher = answers([200, { ok: true, remainingCents: 500 }]);
  await click("customerSaldo.action"); await typeCode();
  await act(async () => { const pay = button("customerSaldo.confirm")!; pay.click(); pay.click(); });
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(sent(fetcher, 0)).toMatchObject({ orderIds: ["order-1", "order-2"], maxCents: 12345, code: CODE });
  expect(localStorage.getItem(KEY)).toBeNull();
  expect(settled).toHaveBeenCalled();
  expect(document.body.textContent).toContain("customerSaldo.paid");
  await click("customerSaldo.back");
  expect(button("bill.payNow")).toBeDefined();
});

it("after no answer, blocks the card, can be reopened, and sends the very same request", async () => {
  const fetcher = answers([503, {}], [429, { error: "slow down" }], [200, { ok: true, remainingCents: 50 }]);
  await click("customerSaldo.action"); await typeCode(); await click("customerSaldo.confirm");
  expect(localStorage.getItem(KEY)).toContain("order-1");
  expect(localStorage.getItem(KEY)).not.toContain(CODE);
  // Closing the window must not lose the way back to it.
  await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
  expect(button("bill.payNow")!.disabled).toBe(true);
  expect(button("customerSaldo.check")!.disabled).toBe(false);
  await click("customerSaldo.check"); await click("customerSaldo.retry");
  // A rate limit says nothing about the first send.
  expect(button("customerSaldo.retry")).toBeDefined();
  await click("customerSaldo.retry");
  expect(sent(fetcher, 1)).toEqual(sent(fetcher, 0));
  expect(sent(fetcher, 2)).toEqual(sent(fetcher, 0));
  expect(localStorage.getItem(KEY)).toBeNull();
});

it("remembers an unanswered payment after a reload, until the bill owes none of its orders", async () => {
  localStorage.setItem(KEY, JSON.stringify({ key: "key", orderIds: ["order-1"], maxCents: 10000 }));
  await act(async () => root.unmount());
  root = createRoot(host); await show();
  expect(button("bill.payNow")!.disabled).toBe(true);
  await show([{ ...order, paid: true } as Order, second]);
  expect(button("bill.payNow")!.disabled).toBe(false);
  expect(localStorage.getItem(KEY)).toBeNull();
});

it("a refusal ends the attempt: the next one has a new key", async () => {
  const fetcher = answers([409, { error: "refused", refusal: "currency" }], [409, { error: "refused", refusal: "currency" }]);
  await click("customerSaldo.action"); await typeCode();
  await click("customerSaldo.confirm"); await click("customerSaldo.confirm");
  expect(sent(fetcher, 1).key).not.toBe(sent(fetcher, 0).key);
  expect(document.body.textContent).toContain("refused");
});

it("offers the card or the staff when the balance is short", async () => {
  answers([409, { error: "short", refusal: "online_mixed" }]);
  await click("customerSaldo.action"); await typeCode(); await click("customerSaldo.confirm");
  expect(document.body.textContent).toContain("customerSaldo.mixed");
  await click("bill.payNow");
  expect(card.payOnline).toHaveBeenCalledWith(expect.objectContaining({ orderIds: ["order-1", "order-2"] }));
});

it("fills in the phone's own card only when opened, and never stores its code", async () => {
  deviceCard.value = { saved: true };
  const fetcher = answers([200, { face: { printedCode: "K7QM-3XW9-TB4R" } }]);
  expect(fetcher).not.toHaveBeenCalled();
  await click("customerSaldo.action");
  expect(fetcher).toHaveBeenCalledWith("/api/rewards", expect.objectContaining({ body: JSON.stringify({ device: "restaurant" }) }));
  expect(document.querySelector<HTMLInputElement>("#customer-saldo-code")!.value).toBe(CODE);
  expect(localStorage.length).toBe(0);
});
