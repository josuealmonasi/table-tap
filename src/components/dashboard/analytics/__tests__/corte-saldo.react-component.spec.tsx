import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { messagesFor, translate } from "@/lib/i18n";
import { EMPTY_TILL } from "@/lib/till";
import type { Corte } from "@/lib/corte";

vi.stubGlobal("React", React);
vi.mock("@/lib/i18n/context", () => ({ useT: () => (key: string, vars?: Record<string, string | number>) => translate(messagesFor("en"), key, vars) }));
vi.mock("@/components/dashboard/cash/ShiftBlock.react-component", () => ({ default: () => null }));
import CorteCard from "../CorteCard.react-component";

const base: Corte = { people: [], totals: EMPTY_TILL, online: 0, onlineSaldo: 0, writtenOff: 0, discounted: 0, refunded: 0,
  onAccount: 0, accountsOwed: 0, unverifiedAdjustments: 0 };
const show = (corte: Corte) => renderToStaticMarkup(
  <CorteCard corte={corte} shifts={[]} currency="MXN" restaurantName="Cafe" day="Today" timeZone="America/Mexico_City" />);

it("shows a day that only put balance back, so the row adds up", () => {
  const back = { ...EMPTY_TILL, count: 1, cash: 100, saldo: -40, total: 60 };
  const html = show({ ...base, people: [{ ...back, actor: "ana@cafe.mx" }], totals: back, onlineSaldo: -25 });
  expect(html).toContain("-MX$40.00");
  expect(html).toContain("-MX$25.00");
});

it("shows the column when two people's balances cancel out, and none without any", () => {
  const ana = { ...EMPTY_TILL, count: 1, saldo: 30, total: 30 }, luis = { ...EMPTY_TILL, count: 1, saldo: -30, total: -30 };
  const label = translate(messagesFor("en"), "till.saldo");
  expect(show({ ...base, people: [{ ...ana, actor: "ana" }, { ...luis, actor: "luis" }], totals: { ...EMPTY_TILL, count: 2 } })).toContain(label);
  const cash = { ...EMPTY_TILL, count: 1, cash: 10, total: 10 };
  expect(show({ ...base, people: [{ ...cash, actor: "ana" }], totals: cash })).not.toContain(label);
});
