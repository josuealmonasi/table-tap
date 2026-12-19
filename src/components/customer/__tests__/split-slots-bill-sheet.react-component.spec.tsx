import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";
import { tableBill } from "@/lib/table-bill";
import type { Order, Restaurant } from "@/lib/types";
const state = vi.hoisted(() => ({ ready: false, split: null as object | null, disabled: false }));
vi.mock("@/lib/i18n/context", () => ({ useT: () => (key: string) => key }));
vi.mock("@/components/ui/Toast.react-component", () => ({ useToast: () => vi.fn() }));
vi.mock("@/components/ui/Modal.react-component", () => ({ Modal: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
vi.mock("@/hooks/useSplit", () => ({ useSplit: () => ({ ...state, diner: "member" }) }));
vi.mock("@/hooks/useBillPayment", () => ({ useBillPayment: () => ({ busy: false, called: false }) }));
vi.mock("@/components/dashboard/QrScanner.react-component", () => ({ default: () => null }));
import BillSheet from "../BillSheet.react-component";
const order = { id: "order", currency: "MXN", total: 100, paid: false, status: "received", items: [] } as unknown as Order;
function render(splitEnabled = true, mixed = false, saldo = false, extra: Record<string, unknown> = {}) {
  return renderToStaticMarkup(<BillSheet open onClose={vi.fn()} bill={tableBill(mixed ? [order, { ...order, id: "usd", currency: "USD" }] : [order], [])}
    restaurant={{ id: "restaurant", currency: "MXN", cards_enabled: true, split_enabled: splitEnabled } as Restaurant}
    tableId="table" sessionId="session" tableLabel="1" photoOf={() => null} canOfferSaldo={saldo} {...extra} />);
}
beforeEach(() => { vi.stubGlobal("React", React); state.ready = false; state.split = null; state.disabled = false; });
it("keeps the waiter while checking parts and offers no whole-bill card button", () => {
  const html = render(); expect(html).toContain("bill.payAtTable"); expect(html).not.toContain("bill.payNow");
});
it.each([true, false])("keeps an existing split payable when the switch is %s", enabled => {
  state.ready = true;
  state.split = { id: "split", status: "locked", modelVersion: 2, revision: 1, currency: "MXN", shares: 2, outstanding: 100, slots: [] };
  const html = render(enabled); expect(html).toContain('data-split-model="2"'); expect(html).not.toContain("bill.payNow");
});
it("keeps the saved-currency parts visible beside another currency's debt", () => {
  state.ready = true;
  state.split = { id: "split", status: "locked", modelVersion: 2, revision: 1, currency: "MXN", shares: 2, outstanding: 0, slots: [] };
  expect(render(true, true)).toContain('data-split-model="2"');
});
it("does not offer legacy share checkout on a bill the waiter is collecting", () => {
  state.ready = true;
  state.split = { id: "old", status: "locked", mine: { amount: 50, paid: false }, ownSince: 0, shares: 2 };
  const html = renderToStaticMarkup(<BillSheet open onClose={vi.fn()} bill={tableBill([order], [])}
    restaurant={{ id: "restaurant", currency: "MXN", cards_enabled: true } as Restaurant}
    tableId="table" sessionId="session" tableLabel="1" staffBill photoOf={() => null} />);
  expect(html).not.toContain("split.payShare"); expect(html).toContain("bill.payAtTable");
});

it("N5: disabling splitting hides new offers while keeping ordinary payment", () => {
  state.ready = true;
  expect(render(true)).toContain("split.ask");
  const html = render(false);
  expect(html).not.toContain("split.ask");
  expect(html).not.toContain('data-split-model="2"');
  expect(html).toContain("bill.payAtTable");
});

it("audit #648: a split_disabled refusal hides the offer the menu's stale flag still allowed", () => {
  state.ready = true;
  state.disabled = true;
  const html = render(true);
  expect(html).not.toContain("split.ask");
  expect(html).toContain("bill.payAtTable");
});

it("hides Saldo when the server switch is off", () => {
  state.ready = true;
  expect(render()).not.toContain("customerSaldo.action");
  expect(render(true, false, true)).toContain("customerSaldo.action");
});

it.each([
  ["waiter opened", { staffBill: true }],
  ["bill is dividing", { dividing: true }],
])("hides Saldo when %s", (_name, props) => {
  state.ready = true;
  expect(render(true, false, true, props as Record<string, unknown>)).not.toContain("customerSaldo.action");
});

it("hides Saldo for another currency and for a bill that already has a tip", () => {
  state.ready = true;
  const usd = renderToStaticMarkup(<BillSheet open onClose={vi.fn()} bill={tableBill([{ ...order, currency: "USD" }], [])}
    restaurant={{ id: "restaurant", currency: "MXN", cards_enabled: true } as Restaurant}
    tableId="table" sessionId="session" tableLabel="1" photoOf={() => null} canOfferSaldo />);
  expect(usd).not.toContain("customerSaldo.action");
  const tipped = { ...order, tip: 5 } as Order;
  const html = renderToStaticMarkup(<BillSheet open onClose={vi.fn()} bill={tableBill([tipped], [])}
    restaurant={{ id: "restaurant", currency: "MXN", cards_enabled: true } as Restaurant}
    tableId="table" sessionId="session" tableLabel="1" photoOf={() => null} canOfferSaldo />);
  expect(html).not.toContain("customerSaldo.action");
  expect(html).toContain("customerSaldo.tip");
});

it("has no Saldo offer for account or pickup orders", () => {
  state.ready = true;
  const notPayable = tableBill([
    { ...order, id: "account", account_id: "account" },
    { ...order, id: "pickup", fulfilment: "pickup" },
  ] as Order[], []);
  const html = renderToStaticMarkup(<BillSheet open onClose={vi.fn()} bill={notPayable}
    restaurant={{ id: "restaurant", currency: "MXN", cards_enabled: true } as Restaurant}
    tableId="table" sessionId="session" tableLabel="1" photoOf={() => null} canOfferSaldo />);
  expect(html).not.toContain("customerSaldo.action");
});
