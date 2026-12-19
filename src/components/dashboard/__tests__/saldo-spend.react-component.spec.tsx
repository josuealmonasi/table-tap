// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { messagesFor, translate } from "@/lib/i18n";
import { useSaldoRecovery } from "@/hooks/useSaldoRecovery";
import type { SaldoSpendInput, SaldoTender } from "@/hooks/useSaldoSpend";
import { spendOutcome, type SpendOutcome } from "@/lib/saldo/spend-outcome";
import SaldoSpendDialog from "../SaldoSpendDialog.react-component";
import TillCard from "../TillCard.react-component";
import PosSalePanel from "../pos/PosSalePanel.react-component";
import { formatMoney } from "@/lib/format";
import { corteFrom } from "@/lib/corte";
import CorteCard from "../analytics/CorteCard.react-component";
import { SETTLES, TAKES_COUNTER_ORDERS } from "@/lib/membership";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock("@/lib/i18n/context", () => ({ useLocale: () => ({ locale: "es" }), useT: () => (key: string, vars?: Record<string, string | number>) => translate(messagesFor("es"), key, vars) }));
vi.mock("@/components/ui/Modal.react-component", () => ({ Modal: ({ open, children, onClose }: { open: boolean; children: React.ReactNode; onClose: () => void }) => open ? <div role="dialog"><button aria-label="close" onClick={onClose} /><div>{children}</div></div> : null }));
vi.mock("@/components/dashboard/QrScanner.react-component", () => ({ default: () => <div data-scanner /> }));
vi.mock("@/components/dashboard/CashChange.react-component", () => ({ default: () => <div data-change /> }));

const toast = vi.hoisted(() => vi.fn());
vi.mock("@/components/ui/Toast.react-component", () => ({ useToast: () => toast }));

let root: Root, host: HTMLDivElement;
const close = vi.fn();
const quote = { quoteId: "quote-1", totalCents: 10000, saldoCents: 6000, restCents: 4000, expiresAt: new Date(Date.now() + 60_000).toISOString() };
let quoteResponse = quote;
beforeEach(() => {
  vi.stubGlobal("React", React); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("crypto", { randomUUID: vi.fn(() => "stable-key") });
  quoteResponse = quote;
  vi.stubGlobal("fetch", vi.fn(async (url: string) => url.endsWith("/quote") ? Response.json(quoteResponse) : Response.json({ remainingCents: 2300 })));
  host = document.createElement("div"); root = createRoot(host); close.mockReset(); paid.mockReset(); settle.mockReset(); toast.mockReset();
});
afterEach(async () => { await act(async () => root.unmount()); vi.unstubAllGlobals(); });
async function render(node: React.ReactNode): Promise<void> { await act(async () => root.render(node)); }
function button(label: string): HTMLButtonElement { return [...host.querySelectorAll("button")].find(b => b.textContent?.includes(label) || b.getAttribute("aria-label") === label)!; }
async function fill(selector: string, value: string): Promise<void> {
  await act(async () => {
    const field = host.querySelector<HTMLInputElement>(selector)!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const enterCard = () => fill("#saldo-card-code", "CARD-123");

it("adds cash, card and Saldo to the collected total, and hides the till option when off", async () => {
  await render(<TillCard till={{ count: 3, total: 100, cash: 40, card: 30, saldo: 30 }} currency="MXN" />);
  expect(host.textContent).toContain(formatMoney(100, "MXN"));
  expect(host.textContent).toContain(formatMoney(30, "MXN"));
  await render(<PosSalePanel lines={[]} items={[]} currency="MXN" total={0} accountAmount={0} locked={false} canChargeAccount={false}
    onCharge={vi.fn()} onChargeAccount={vi.fn()} onChangeQty={vi.fn()} onEdit={vi.fn()} canOfferSaldo={false} />);
  expect(host.textContent).not.toContain("Cobrar con saldo");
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

const scope = { maxCents: 10000, tableId: "table", orderIds: ["o"] };
const paid = vi.fn();
const settle = vi.fn<(id: string, tender: SaldoTender, resent: boolean) => Promise<SpendOutcome>>();
const dialog = (over: Partial<SaldoSpendInput> = {}) =>
  <SaldoSpendDialog open till={false} onClose={close} onPaid={paid} currency="MXN" scope={scope} settle={settle} {...over} />;
async function toQuote(over: Partial<SaldoSpendInput> = {}): Promise<void> {
  await render(dialog(over));
  await enterCard();
  await act(async () => button("Consultar saldo").click());
}
async function payByCard(reference = "VOUCHER-1"): Promise<void> {
  await act(async () => {
    const select = host.querySelector<HTMLSelectElement>("#saldo-tender")!;
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(select, "card");
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await fill("#saldo-terminal-ref", reference);
}
const cancels = () => vi.mocked(fetch).mock.calls.filter(([url]) => url === "/api/saldo/cancel").length;
/** What the server says when the quote is given back. */
function fate(answer: () => Response): void {
  vi.mocked(fetch).mockImplementation(async url => String(url).endsWith("/cancel") ? answer() : Response.json(quoteResponse));
}

it("keeps the card code out of browser storage", async () => {
  await toQuote();
  expect(localStorage.length).toBe(0);
  expect(sessionStorage.length).toBe(0);
});

it("shows what Saldo pays and what is left, then collects the rest in cash", async () => {
  settle.mockResolvedValueOnce({ state: "paid", remainingCents: 2300 });
  await toQuote();
  expect(host.textContent).toContain("60.00");
  expect(host.textContent).toContain("40.00");
  expect(host.querySelector("[data-change]")).toBeTruthy();
  await act(async () => button("Confirmar cobro").click());
  expect(settle).toHaveBeenCalledWith("quote-1", { method: "cash", terminalRef: "" }, false);
  expect(paid).toHaveBeenCalledOnce();
  expect(toast).toHaveBeenCalledWith(expect.stringContaining("23.00"));
});

it("asks for no other tender when the balance covers it all", async () => {
  quoteResponse = { ...quote, saldoCents: 10000, restCents: 0 };
  settle.mockResolvedValueOnce({ state: "paid", remainingCents: 0 });
  await toQuote();
  expect(host.querySelector("#saldo-tender")).toBeNull();
  await act(async () => button("Confirmar cobro").click());
  expect(settle).toHaveBeenCalledWith("quote-1", { method: "saldo", terminalRef: "" }, false);
});

it("repeats an unanswered quote request under the same key", async () => {
  vi.mocked(fetch).mockRejectedValueOnce(new Error("network"));
  await toQuote();
  await act(async () => button("Consultar saldo").click());
  const keys = vi.mocked(fetch).mock.calls.filter(([url]) => url === "/api/saldo/quote").map(([, init]) => JSON.parse(init!.body as string).key);
  expect(keys).toHaveLength(2);
  expect(keys[0]).toBe(keys[1]);
});

it("gives the quote back before scanning another card", async () => {
  await toQuote();
  await act(async () => button("Usar otra tarjeta").click());
  expect(cancels()).toBe(1);
  expect(host.querySelector("#saldo-card-code")).toBeTruthy();
});

it("an unanswered payment locks its tender and repeats exactly", async () => {
  settle.mockResolvedValueOnce({ state: "unknown" }).mockResolvedValueOnce({ state: "paid", remainingCents: null });
  await toQuote();
  await payByCard();
  await act(async () => button("Confirmar cobro").click());
  expect(host.textContent).toContain("No pudimos confirmar el cobro");
  expect(host.querySelector<HTMLInputElement>("#saldo-terminal-ref")!.disabled).toBe(true);
  expect(host.querySelector<HTMLSelectElement>("#saldo-tender")!.disabled).toBe(true);
  await act(async () => button("Intentar de nuevo").click());
  expect(settle.mock.calls).toEqual([
    ["quote-1", { method: "card", terminalRef: "VOUCHER-1" }, false],
    ["quote-1", { method: "card", terminalRef: "VOUCHER-1" }, true],
  ]);
  expect(paid).toHaveBeenCalledOnce();
});

it("closing after an unanswered payment finds it was collected, and never lets it be charged again", async () => {
  settle.mockResolvedValueOnce({ state: "unknown" }).mockResolvedValueOnce({ state: "paid", remainingCents: 2300 });
  fate(() => Response.json({ refusal: "quote_settled" }, { status: 409 }));
  await toQuote();
  await act(async () => button("Confirmar cobro").click());
  await act(async () => button("close").click());
  expect(settle).toHaveBeenLastCalledWith("quote-1", { method: "cash", terminalRef: "" }, true);
  expect(paid).toHaveBeenCalledOnce();
  expect(close).not.toHaveBeenCalled();
});

it("stays open while nobody can say whether it was collected", async () => {
  settle.mockResolvedValueOnce({ state: "unknown" });
  fate(() => { throw new Error("network"); });
  await toQuote();
  await act(async () => button("Confirmar cobro").click());
  await act(async () => button("close").click());
  expect(close).not.toHaveBeenCalled();
  expect(host.querySelector("#saldo-confirm")).toBeTruthy();
});

it("a cart emptied under an unanswered payment is not a new attempt", async () => {
  settle.mockResolvedValueOnce({ state: "unknown" });
  await toQuote();
  await act(async () => button("Confirmar cobro").click());
  await render(dialog({ scope: { ...scope, maxCents: 0 } }));
  expect(cancels()).toBe(0);
  expect(button("Intentar de nuevo")).toBeTruthy();
});

it("a refusal after a terminal charge says what to do with that charge, at the till and on a bill", async () => {
  for (const [till, words] of [[true, "cancela ese cobro"], [false, "pago parcial"]] as const) {
    settle.mockResolvedValueOnce({ state: "refused", error: "Cambió la cuenta.", refusal: "quote_stale" });
    await toQuote({ till, scope: { ...scope, till } });
    await payByCard();
    await act(async () => button("Confirmar cobro").click());
    expect(host.textContent).toContain("Cambió la cuenta.");
    expect(host.textContent).toContain(words);
    expect(button("Confirmar cobro").disabled).toBe(true);
    await act(async () => button("Usar otra tarjeta").click());
    // The next customer never starts with this one's reference.
    await enterCard();
    await act(async () => button("Consultar saldo").click());
    expect(host.querySelector("#saldo-terminal-ref")).toBeNull();
    await act(async () => button("Usar otra tarjeta").click());
  }
});

it("shows the route's translated refusal message", async () => {
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ error: "Saldo solo paga ventas en pesos mexicanos.", refusal: "currency" }, { status: 409 }));
  await toQuote();
  expect(host.textContent).toContain("Saldo solo paga ventas en pesos mexicanos.");
});

it("only the quote's own refusal settles a payment that was sent before", () => {
  expect(spendOutcome(409, { error: "x" }, false, "f")).toMatchObject({ state: "refused" });
  expect(spendOutcome(429, { error: "x" }, true, "f")).toEqual({ state: "unknown" });
  expect(spendOutcome(409, { refusal: "quote_cancelled" }, true, "f")).toMatchObject({ state: "refused", error: "f" });
  expect(spendOutcome(503, { refusal: "quote" }, false, "f")).toEqual({ state: "unknown" });
  expect(spendOutcome(200, { saldo: { remainingCents: 5 } }, false, "f")).toEqual({ state: "paid", remainingCents: 5 });
});

function Recovery({ id, resolved }: { id: string | null; resolved: (collected: boolean) => void }) {
  return <p>{useSaldoRecovery(id, resolved) ? "checking" : "clear"}</p>;
}
it.each([
  [() => Response.json({ refusal: "quote_settled" }, { status: 409 }), true],
  [() => Response.json({ ok: true }), false],
])("a reloaded till learns the fate of its last Saldo payment (%#)", async (answer, collected) => {
  const resolved = vi.fn();
  fate(answer);
  await render(<Recovery id="quote-1" resolved={resolved} />);
  expect(resolved).toHaveBeenCalledWith(collected);
});
it("a reloaded till keeps asking, and keeps the cart locked, until it gets an answer", async () => {
  vi.useFakeTimers();
  try {
    const resolved = vi.fn();
    fate(() => Response.json({}, { status: 500 }));
    await render(<Recovery id="quote-1" resolved={resolved} />);
    expect(host.textContent).toBe("checking");
    expect(resolved).not.toHaveBeenCalled();
    fate(() => Response.json({ ok: true }));
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(resolved).toHaveBeenCalledWith(false);
  } finally { vi.useRealTimers(); }
});
