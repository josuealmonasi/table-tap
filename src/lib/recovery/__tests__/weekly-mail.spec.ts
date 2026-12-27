import { expect, it } from "vitest";
import type { DepositDay, DepositRecord } from "@/lib/terminal";
import { depositsOfWeek, marginsOfWeek, type WeeklyFigures } from "../weekly-figures";
import { weeklyMail } from "../weekly-mail";

const from = new Date("2026-12-14T06:00:00Z");
const to = new Date("2026-12-21T06:00:00Z");
const day = (name: string, deposit: Partial<DepositRecord> | null, more: Partial<DepositDay> = {}): DepositDay => ({
  day: name, count: 1, takings: 500, tips: 0, fee: 0, givenBack: 0, expected: 500, late: 0, expectedOn: name,
  deposit: deposit && { created_at: "2026-12-16T18:00:00Z", received: 500, ...deposit } as DepositRecord,
  status: "received", ...more,
});
const options = { name: "Bistro <1>", currency: "MXN", timezone: "America/Mexico_City", locale: "es" as const, owner: true,
  dashboard: "https://t.example/dashboard", stop: "https://t.example/stop", oneClick: "https://t.example/one" };
const quiet: WeeklyFigures = { from, lastDay: new Date("2026-12-20T06:00:00Z"), sales: 12500, change: 8, orders: 50,
  regulars: null, deposits: null, margins: null, buy: null };

it("counts the deposits recorded that week and says how much each one was short", () => {
  expect(depositsOfWeek([
    day("2026-12-15", { received: 380 }, { status: "short", late: 20 }),
    day("2026-12-14", {}),
    day("2026-12-08", { created_at: "2026-12-10T18:00:00Z", received: 100 }, { status: "short" }),
    day("2026-12-16", null, { status: "overdue" }),
    day("2026-12-18", null, { status: "due" }),
    // Last month's, already told in its own week.
    day("2026-11-16", null, { status: "overdue" }),
  ], "2026-12-14", from, to)).toEqual({ checked: 2, short: [{ day: "2026-12-15", missing: 140 }], unrecorded: 1 });
});

it("says nothing about deposits to a restaurant that never records one", () => {
  expect(depositsOfWeek([day("2026-12-16", null, { status: "overdue" })], "2026-12-14", from, to)).toBeNull();
});

it("adds up what each product lost when more than one ingredient rose", () => {
  const rise = (name: string, products: [string, number, number][]) => ({ ingredientId: name, name, unit: "g" as const, before: 1, after: 2,
    at: "2026-12-15", products: products.map(([itemId, marginBefore, marginAfter]) => ({ itemId, name: itemId, emoji: null, marginBefore, marginAfter })) });
  const margin = (name: string, value: number | null, isAddon = false) => ({ itemId: name, name, emoji: null, isAddon, price: 10, net: 10, cost: 1,
    fee: 0, margin: value, marginPct: null });
  expect(marginsOfWeek([rise("Leche", [["Latte", 30, 28], ["Moka", 20, 19.5], ["Té", 20, 19.95]]), rise("Café", [["Latte", 31, 28]])],
    [margin("Sopa", -2), margin("Extra", -1, true), margin("Pan", null), margin("Latte", 28), margin("Té", 19.95)])).toEqual({
    drops: [{ name: "Latte", less: 5, because: ["Leche", "Café"] }, { name: "Moka", less: 0.5, because: ["Leche"] }], belowCost: ["Sopa"] });
  expect(marginsOfWeek([rise("Sal", [])], [margin("Latte", 3)])).toBeNull();
});

it("tells the week in both its forms, naming the restaurant safely", () => {
  const mail = weeklyMail({ ...quiet,
    regulars: { returning: 12, first: 5, rewards: 0 },
    deposits: { checked: 2, short: [{ day: "2026-12-15", missing: 140 }], unrecorded: 0 },
    margins: { drops: [{ name: "Latte", less: 5, because: ["Leche", "Café"] }], belowCost: [] },
    buy: Array.from({ length: 8 }, (_, i) => ({ name: `Harina ${i}`, unit: "g" as const, packs: 2, packSize: 5000, cost: 340, currency: "MXN", urgent: i === 0 })),
  }, options);
  expect(mail.html).toContain("Bistro &lt;1&gt;");
  expect(mail.html).not.toContain("Bistro <1>");
  for (const line of ["▲ 8% vs. la semana anterior", "Clientes que volvieron · 12", "Ventas del martes 15 de diciembre: al depósito le faltaron MX$140",
    "Latte (subió Leche, Café) · MX$5 menos por pieza", "Harina 0 (se acaba pronto) · 2 × 5 kg · MX$340", "Y 2 más", "https://t.example/stop"]) {
    expect(mail.text).toContain(line);
  }
  expect(mail.text).not.toContain("Recompensas");
  expect(mail.text).not.toContain("Harina 6");
});

it("leaves out what a tier does not carry, and says when every deposit matched", () => {
  const plain = weeklyMail(quiet, { ...options, locale: "en" }).text;
  for (const title of ["Your visit card", "deposits", "What to buy", "leave you less"]) expect(plain).not.toContain(title);
  expect(weeklyMail({ ...quiet, deposits: { checked: 6, short: [], unrecorded: 0 } }, options).text)
    .toContain("Registraste 6 depósitos y todos coinciden con tus ventas.");
});
