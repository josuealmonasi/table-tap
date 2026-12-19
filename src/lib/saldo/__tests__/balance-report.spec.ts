import { expect, it, vi } from "vitest";
import { monthRange, readSaldoBalanceReport, reportMonths, saldoReportCsv, type SaldoBalanceReport } from "../balance-report";
import type { SaldoDb } from "../call";

const ZONE = "America/Mexico_City";
const still = { loads: 0, bonuses: 0, spends: 0, returns: 0, refunds: 0, clawbacks: 0 };
const report: SaldoBalanceReport = { opening_cents: 1000, closing_cents: 8550, closing_paid_cents: 8050, owed_now_cents: 300,
  days: [{ ...still, day: "2026-12-01", loads: 10000, bonuses: 500 }, { ...still, day: "2026-12-03", spends: -2950 }] };
const answering = (data: unknown, error: unknown = null) => ({ rpc: vi.fn(async () => ({ data, error })) });
const read = (db: ReturnType<typeof answering>) => readSaldoBalanceReport(db as unknown as SaldoDb, "r", new Date("2026-12-01T06:00:00Z"), new Date("2027-01-01T06:00:00Z"));

it("shows a report only when it was read and adds up", async () => {
  const db = answering(report);
  expect(await read(db)).toEqual(report);
  expect(db.rpc).toHaveBeenCalledWith("saldo_balance_report_v1", { p_restaurant: "r", p_from: "2026-12-01T06:00:00.000Z", p_to: "2027-01-01T06:00:00.000Z" });
  await expect(read(answering({ ...report, closing_cents: 8551 }))).rejects.toThrow("do not add up");
  await expect(read(answering(null, { code: "XX000", message: "down" }))).rejects.toThrow("down");
  await expect(read(answering(null))).rejects.toThrow("answered nothing");
});

it("offers twelve months on the restaurant's clock, across the year", () => {
  // Still December 31 in Mexico City.
  const months = reportMonths(new Date("2027-01-01T03:00:00Z"), ZONE);
  expect([months.length, months[0], months[1], months[11]]).toEqual([12, "2026-12", "2026-11", "2026-01"]);
});

it("turns a month into its local bounds and refuses anything else", () => {
  const now = new Date("2026-12-19T12:00:00Z");
  expect(monthRange("2026-12", now, ZONE)).toEqual({ from: new Date("2026-12-01T06:00:00Z"), to: new Date("2027-01-01T06:00:00Z") });
  expect(monthRange("2026-11", now, "Pacific/Kiritimati")?.from).toEqual(new Date("2026-10-31T10:00:00Z"));
  for (const bad of [null, "", "2026-13", "2026-1", "2027-01", "2026-12-01", "=1+1"]) expect(monthRange(bad, now, ZONE)).toBeNull();
});

it("writes one row a day with a running balance, and keeps negatives as numbers", () => {
  const lines = saldoReportCsv(report).split("\r\n");
  expect(lines[0]).toBe('\uFEFF"day","opening","loads","bonuses","spends","returns","refunds","clawbacks","closing"');
  expect(lines[1]).toBe('"2026-12-01",10.00,100.00,5.00,0.00,0.00,0.00,0.00,115.00');
  expect(lines[2]).toBe('"2026-12-03",115.00,0.00,0.00,-29.50,0.00,0.00,0.00,85.50');
  expect(lines[3]).toBe('"total",10.00,100.00,5.00,-29.50,0.00,0.00,0.00,85.50');
  expect(lines.slice(5, 8)).toEqual(['"closing_paid",80.50', '"closing_bonus",5.00', '"owed_to_customers_today",3.00']);
});
