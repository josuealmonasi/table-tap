// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
import { LocaleProvider } from "@/lib/i18n/context";
import SaldoBalanceCard from "../SaldoBalanceCard.react-component";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.stubGlobal("React", React);

it("lists only what moved, between the two balances, and downloads the chosen month", async () => {
  const box = document.createElement("div");
  const root = createRoot(box);
  const day = { day: "2026-12-01", loads: 10000, bonuses: 0, spends: -2500, returns: 0, refunds: 0, clawbacks: 0 };
  await act(async () => root.render(
    <LocaleProvider locale="en">
      <SaldoBalanceCard months={["2026-12", "2026-11"]}
        report={{ opening_cents: 1000, closing_cents: 8500, closing_paid_cents: 8500, owed_now_cents: 0, days: [day] }} />
    </LocaleProvider>));
  const lines = [...box.querySelectorAll("dl > div")].map(line => line.querySelector("dt")?.textContent);
  expect(lines).toEqual(["At the start of the period", "Top-ups", "Used on purchases", "At the end of the period"]);
  const select = box.querySelector("select")!;
  expect(box.querySelector("a")?.getAttribute("href")).toBe("/api/saldo/report?month=2026-12");
  await act(async () => { select.value = "2026-11"; select.dispatchEvent(new Event("change", { bubbles: true })); });
  expect(box.querySelector("a")?.getAttribute("href")).toBe("/api/saldo/report?month=2026-11");
  await act(async () => root.unmount());
});
