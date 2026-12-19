// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { messagesFor, translate, type Locale } from "@/lib/i18n";
import type { ShiftView } from "@/lib/cash-shift";
const state = vi.hoisted(() => ({ locale: "en" as Locale }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/lib/i18n/context", () => ({ useLocale: () => ({ locale: state.locale }), useT: () =>
  (key: string, vars?: Record<string, string | number>) => translate(messagesFor(state.locale), key, vars) }));
vi.mock("@/components/ui/Toast.react-component", () => ({ useToast: () => vi.fn() }));
vi.mock("@/components/ui/ConfirmDialog.react-component", () => ({ useConfirm: () => async () => true }));
vi.mock("@/components/dashboard/cash/CashMovementDialog.react-component", () => ({ default: () => null }));
vi.mock("@/components/dashboard/cash/CloseShiftDialog.react-component", () => ({ default: () => null }));
import ShiftBlock from "@/components/dashboard/cash/ShiftBlock.react-component";
import ShiftRecord from "@/components/dashboard/cash/ShiftRecord.react-component";

let host: HTMLDivElement, root: Root;
// Opening 100 + sales 50 + top-ups 200 − withdrawals 10 = 340: the lines add up to the expected total.
const view = (saldoLoads: number, closed = false): ShiftView => ({
  shift: { id: "shift", currency: "MXN", opened_by: "cashier", opened_at: "2026-12-18T08:00:00Z",
    opening_amount: 100, closed_by: closed ? "manager" : null, closed_at: closed ? "2026-12-18T16:00:00Z" : null,
    counted_cash: 140 + saldoLoads, expected_cash: closed ? 140 + saldoLoads : null, difference: 0, difference_note: null,
    explained_by: null },
  sum: { opening: 100, cashSales: 50, withdrawn: 10, expected: 140 + saldoLoads, saldoLoads },
  otherCurrencies: [], trail: [], withdrawals: [],
});
const t = (key: string) => translate(messagesFor(state.locale), key);
beforeEach(() => {
  vi.stubGlobal("React", React); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it("has the top-up line in both languages", () => {
  expect(translate(messagesFor("es"), "corte.saldoLoads")).toBe("Recargas de saldo");
  expect(translate(messagesFor("en"), "corte.saldoLoads")).toBe("Balance top-ups");
});

it.each(["es", "en"] as const)("shows the drawer's top-ups so the open shift adds up (%s)", async locale => {
  state.locale = locale;
  await act(async () => root.render(<ShiftBlock shifts={[view(200)]} currency="MXN" timeZone="UTC" restaurantName="Cafe" />));
  const rows = [...host.querySelectorAll('[role="row"]')].map(row => row.textContent);
  expect(rows).toEqual([`${t("corte.opening")}MX$100.00`, `+ ${t("corte.cashSales")}MX$50.00`,
    `+ ${t("corte.saldoLoads")}MX$200.00`, `− ${t("corte.withdrawals")}MX$10.00`, `${t("corte.expected")}MX$340.00`]);
});

it("omits the top-up line when the drawer took none", async () => {
  await act(async () => root.render(<ShiftBlock shifts={[view(0)]} currency="MXN" timeZone="UTC" restaurantName="Cafe" />));
  expect(host.textContent).not.toContain(t("corte.saldoLoads"));
});

it.each(["es", "en"] as const)("prints the top-ups on the closed sheet, and only when there were some (%s)", async locale => {
  state.locale = locale;
  const write = vi.fn();
  vi.spyOn(window, "open").mockReturnValue({ document: { write, close: vi.fn() }, focus: vi.fn(), print: vi.fn() } as unknown as Window);
  await act(async () => root.render(<ShiftRecord view={view(200, true)} timeZone="UTC" restaurantName="Cafe" />));
  const print = async () => act(async () => {
    [...host.querySelectorAll("button")].find(button => button.textContent === t("shift.print"))!.click();
  });
  await print();
  expect(write.mock.calls[0][0]).toContain(`+ ${t("corte.saldoLoads")}`);
  expect(write.mock.calls[0][0]).toContain("MX$200.00");
  await act(async () => root.render(<ShiftRecord view={view(0, true)} timeZone="UTC" restaurantName="Cafe" />));
  await print();
  expect(write.mock.calls[1][0]).not.toContain(t("corte.saldoLoads"));
});

// Opening 100 + sales 50 + top-ups 200 − top-ups handed back 80 − withdrawals 10 = 260.
it.each(["es", "en"] as const)("shows and prints the top-ups handed back in cash, so the lines still add up (%s)", async locale => {
  state.locale = locale;
  const given = view(200);
  given.sum = { ...given.sum, saldoRefunds: 80, expected: 260 };
  await act(async () => root.render(<ShiftBlock shifts={[given]} currency="MXN" timeZone="UTC" restaurantName="Cafe" />));
  const rows = [...host.querySelectorAll('[role="row"]')].map(row => row.textContent);
  expect(rows).toEqual([`${t("corte.opening")}MX$100.00`, `+ ${t("corte.cashSales")}MX$50.00`,
    `+ ${t("corte.saldoLoads")}MX$200.00`, `− ${t("corte.saldoRefunds")}MX$80.00`, `− ${t("corte.withdrawals")}MX$10.00`,
    `${t("corte.expected")}MX$260.00`]);
  const write = vi.fn();
  vi.spyOn(window, "open").mockReturnValue({ document: { write, close: vi.fn() }, focus: vi.fn(), print: vi.fn() } as unknown as Window);
  const closed = { ...view(200, true), sum: given.sum };
  await act(async () => root.render(<ShiftRecord view={closed} timeZone="UTC" restaurantName="Cafe" />));
  await act(async () => {
    [...host.querySelectorAll("button")].find(button => button.textContent === t("shift.print"))!.click();
  });
  expect(write.mock.calls[0][0]).toContain(`− ${t("corte.saldoRefunds")}`);
});
