// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { messagesFor, translate } from "@/lib/i18n";
import SaldoSpendDialog from "../SaldoSpendDialog.react-component";
import TillCard from "../TillCard.react-component";
import PosSalePanel from "../pos/PosSalePanel.react-component";
import { formatMoney } from "@/lib/format";
import { corteFrom } from "@/lib/corte";
import CorteCard from "../analytics/CorteCard.react-component";
import { SETTLES, TAKES_COUNTER_ORDERS } from "@/lib/membership";

vi.mock("@/lib/i18n/context", () => ({ useT: () => (key: string, vars?: Record<string, string | number>) => translate(messagesFor("es"), key, vars) }));
vi.mock("@/components/ui/Modal.react-component", () => ({ Modal: ({ open, children, onClose }: { open: boolean; children: React.ReactNode; onClose: () => void }) => open ? <div role="dialog"><button aria-label="close" onClick={onClose} /><div>{children}</div></div> : null }));
vi.mock("@/components/dashboard/QrScanner.react-component", () => ({ default: () => <div data-scanner /> }));
vi.mock("@/components/dashboard/CashChange.react-component", () => ({ default: () => <div data-change /> }));

let root: Root, host: HTMLDivElement;
const close = vi.fn();
const quote = { quoteId: "quote-1", totalCents: 10000, saldoCents: 6000, restCents: 4000, expiresAt: new Date(Date.now() + 60_000).toISOString() };
let quoteResponse = quote;
beforeEach(() => {
  vi.stubGlobal("React", React); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("crypto", { randomUUID: vi.fn(() => "stable-key") });
  quoteResponse = quote;
  vi.stubGlobal("fetch", vi.fn(async (url: string) => url.endsWith("/quote") ? Response.json(quoteResponse) : Response.json({ remainingCents: 2300 })));
  host = document.createElement("div"); root = createRoot(host); close.mockReset();
});
afterEach(async () => { await act(async () => root.unmount()); vi.unstubAllGlobals(); });
async function render(node: React.ReactNode): Promise<void> { await act(async () => root.render(node)); }
function button(label: string): HTMLButtonElement { return [...host.querySelectorAll("button")].find(b => b.textContent?.includes(label))!; }
async function fill(selector: string, value: string): Promise<void> {
  await act(async () => {
    const field = host.querySelector<HTMLInputElement>(selector)!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const enterCard = () => fill("#saldo-card-code", "CARD-123");

it("does not offer a browser storage path for the scanned code", async () => {
  await render(<SaldoSpendDialog open onClose={close} restaurantId="r" kind="bill" currency="MXN" amount={100} orderIds={["o"]} />);
  expect(host.querySelector("#saldo-card-code")).toBeTruthy();
  expect(localStorage.length).toBe(0); expect(sessionStorage.length).toBe(0);
});

it("adds cash, card and Saldo to the collected total, and hides the till option when off", async () => {
  await render(<TillCard till={{ count: 3, total: 100, cash: 40, card: 30, saldo: 30 }} currency="MXN" />);
  expect(host.textContent).toContain(formatMoney(100, "MXN"));
  expect(host.textContent).toContain(formatMoney(30, "MXN"));
  await render(<PosSalePanel lines={[]} items={[]} currency="MXN" total={0} accountAmount={0} locked={false} canChargeAccount={false}
    onCharge={vi.fn()} onChargeAccount={vi.fn()} onChangeQty={vi.fn()} onEdit={vi.fn()} canOfferSaldo={false} />);
  expect(host.textContent).not.toContain("Saldo");
});

it("keeps waiters eligible for bill settlement and out of the till", () => {
  expect(SETTLES("waiter")).toBe(true);
  expect(TAKES_COUNTER_ORDERS("waiter")).toBe(false);
});

it("shows the register's Saldo figure in the summed takings", async () => {
  const corte = corteFrom([
    { amount: 40, method: "cash", actor_email: "staff@example.test" },
    { amount: 30, method: "card", actor_email: "staff@example.test" },
    { amount: 30, method: "saldo", actor_email: "staff@example.test" },
  ]);
  await render(<CorteCard corte={corte} shifts={[]} currency="MXN" restaurantName="Demo" day="today" timeZone="UTC" />);
  expect(host.textContent).toContain("Saldo");
  expect(host.textContent).toContain(formatMoney(corte.totals.total, "MXN"));
  expect(host.textContent).toContain(formatMoney(corte.totals.saldo, "MXN"));
});

it("shows the held balance and remainder, then collects a mixed cash bill", async () => {
  const settled = vi.fn();
  await render(<SaldoSpendDialog open onClose={close} onSettled={settled} restaurantId="r" kind="bill" currency="MXN" amount={100} orderIds={["o"]} />);
  await enterCard();
  await act(async () => button("Consultar saldo").click());
  expect(host.textContent).toContain("60.00"); expect(host.textContent).toContain("40.00");
  expect(host.querySelector("[data-change]")).toBeTruthy();
  await act(async () => button("Confirmar cobro").click());
  const request = vi.mocked(fetch).mock.calls.find(([url]) => url === "/api/saldo/collect")!;
  expect(JSON.parse(request[1]!.body as string)).toMatchObject({ quoteId: "quote-1", method: "cash" });
  expect(settled).toHaveBeenCalled(); expect(host.textContent).toContain("23.00");
});

it("uses the same quote key after an unconfirmed quote request", async () => {
  vi.mocked(fetch).mockRejectedValueOnce(new Error("network"));
  await render(<SaldoSpendDialog open onClose={close} restaurantId="r" kind="bill" currency="MXN" amount={100} orderIds={["o"]} />);
  await enterCard();
  await act(async () => button("Consultar saldo").click()); await act(async () => button("Consultar saldo").click());
  const requests = vi.mocked(fetch).mock.calls.filter(([url]) => url === "/api/saldo/quote");
  expect(JSON.parse(requests[0]![1]!.body as string).key).toBe(JSON.parse(requests[1]![1]!.body as string).key);
});

it("cancels a quote on Escape or going back to the card step", async () => {
  await render(<SaldoSpendDialog open onClose={close} restaurantId="r" kind="bill" currency="MXN" amount={100} orderIds={["o"]} />);
  await enterCard();
  await act(async () => button("Consultar saldo").click());
  await act(async () => button("Volver").click());
  expect(vi.mocked(fetch).mock.calls.some(([url, init]) => url === "/api/saldo/cancel" && JSON.parse(init!.body as string).quoteId === "quote-1")).toBe(true);
});

it("settles a full balance without asking for another tender", async () => {
  quoteResponse = { ...quote, saldoCents: 10000, restCents: 0 };
  await render(<SaldoSpendDialog open onClose={close} restaurantId="r" kind="bill" currency="MXN" amount={100} orderIds={["o"]} />);
  await enterCard(); await act(async () => button("Consultar saldo").click());
  expect(host.querySelector("#saldo-tender")).toBeNull();
  await act(async () => button("Confirmar cobro").click());
  const body = JSON.parse(vi.mocked(fetch).mock.calls.find(([url]) => url === "/api/saldo/collect")![1]!.body as string);
  expect(body.method).toBeUndefined();
});

it("sends a terminal reference with a mixed collection", async () => {
  await render(<SaldoSpendDialog open onClose={close} restaurantId="r" kind="bill" currency="MXN" amount={100} orderIds={["o"]} />);
  await enterCard(); await act(async () => button("Consultar saldo").click());
  await act(async () => { const select = host.querySelector<HTMLSelectElement>("#saldo-tender")!; Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(select, "card"); select.dispatchEvent(new Event("change", { bubbles: true })); });
  await fill("#saldo-terminal-ref", "VOUCHER-1");
  await act(async () => button("Confirmar cobro").click());
  const body = JSON.parse(vi.mocked(fetch).mock.calls.find(([url]) => url === "/api/saldo/collect")![1]!.body as string);
  expect(body).toMatchObject({ method: "card", terminalRef: "VOUCHER-1" });
});

it("keeps the till sale reference and tip in its quote, then settles the same quote", async () => {
  const onTillSettle = vi.fn(async () => ({ ok: true, remainingCents: 2300 }));
  await render(<SaldoSpendDialog open onClose={close} restaurantId="r" kind="till" currency="MXN" amount={100}
    posRef="pos-sale-1" items={[{ itemId: "dish", qty: 1 }]} tipPct={10} onTillSettle={onTillSettle} />);
  await enterCard(); await act(async () => button("Consultar saldo").click());
  const request = vi.mocked(fetch).mock.calls.find(([url]) => url === "/api/saldo/quote")!;
  expect(JSON.parse(request[1]!.body as string)).toMatchObject({ posRef: "pos-sale-1", tipPct: 10 });
  await act(async () => button("Confirmar cobro").click());
  expect(onTillSettle).toHaveBeenCalledWith("quote-1", "pos-sale-1", "cash", "");
  expect(host.textContent).toContain("23.00");
});

it("shows the route's translated refusal message", async () => {
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ error: "Saldo solo paga ventas en pesos mexicanos.", refusal: "currency" }, { status: 409 }));
  await render(<SaldoSpendDialog open onClose={close} restaurantId="r" kind="bill" currency="MXN" amount={100} orderIds={["o"]} />);
  await enterCard(); await act(async () => button("Consultar saldo").click());
  expect(host.textContent).toContain("Saldo solo paga ventas en pesos mexicanos.");
});
