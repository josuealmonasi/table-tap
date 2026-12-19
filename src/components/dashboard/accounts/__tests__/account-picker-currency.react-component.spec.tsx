// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { messagesFor, translate } from "@/lib/i18n";
import type { AccountListItem } from "@/hooks/useOpenAccounts";
import AccountPicker from "../AccountPicker.react-component";

const state = vi.hoisted(() => ({ locale: "en" as "en" | "es", accounts: [] as unknown[] }));
vi.mock("@/lib/i18n/context", () => ({ useT: () => (key: string, vars?: Record<string, string | number>) => translate(messagesFor(state.locale), key, vars) }));
vi.mock("@/hooks/useOpenAccounts", () => ({ useOpenAccounts: () => ({ accounts: state.accounts, failed: false, reload: vi.fn() }) }));

let host: HTMLDivElement, root: Root;
const account = (over: Partial<AccountListItem>): AccountListItem => ({
  id: "a1", name: "Lupita", email: null, code: "X", credit_limit: 500, credit_currency: "MXN", status: "open",
  opened_by: "o", opened_at: "2026-12-01", owed: 0, currency: null, balances: [], lastChargeAt: null, checkout_until: null, ...over,
});
async function render(currency: string): Promise<HTMLButtonElement> {
  await act(async () => root.render(<AccountPicker active amount={100} currency={currency} onPick={vi.fn()} />));
  return host.querySelector("button.tt-account-pick") as HTMLButtonElement;
}
beforeEach(() => {
  vi.stubGlobal("React", React); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); state.locale = "en";
  host = document.createElement("div"); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); vi.unstubAllGlobals(); });

it.each(["en", "es"] as const)("refuses a sale in another currency than the ceiling's, and shows the ceiling in its own (%s)", async locale => {
  state.locale = locale; state.accounts = [account({})];
  const pick = await render("USD");
  expect(pick.disabled).toBe(true);
  const t = (key: string, vars?: Record<string, string>) => translate(messagesFor(locale), key, vars);
  expect(host.textContent).toContain(t("apiErr.accountLimitCurrency", { limit: "MX$500.00", currency: "USD" }));
  expect(host.textContent).not.toContain("US$500.00");
});

it("offers the account when the sale is in the ceiling's currency", async () => {
  state.accounts = [account({})];
  expect((await render("MXN")).disabled).toBe(false);
});

it("measures a legacy ceiling in its last charge's currency, as the server reports it", async () => {
  // Paid off, so no balance says which currency; the server's limitCurrency does.
  state.accounts = [account({ credit_currency: null, limitCurrency: "USD", owed: 0, balances: [] })];
  expect((await render("MXN")).disabled).toBe(true);
  expect((await render("USD")).disabled).toBe(false);
});

it.each(["en", "es"] as const)("refuses a legacy ceiling nobody approved and says a manager must set it (%s)", async locale => {
  state.locale = locale; state.accounts = [account({ credit_currency: null, limitCurrency: null })];
  expect((await render("MXN")).disabled).toBe(true);
  expect(host.textContent).toContain(translate(messagesFor(locale), "apiErr.accountLimitUnapproved"));
});
