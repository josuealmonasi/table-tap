import { localDayKey, startOfLocalMonth } from "@/lib/day-window";
import { invoiceCsvCell } from "@/lib/facturas/export";
import { callSaldo, type SaldoDb } from "./call";

/** The journal's movements, as `saldo_balance_report_v1` adds them up: signed centavos. */
export const SALDO_MOVES = ["loads", "bonuses", "spends", "returns", "refunds", "clawbacks"] as const;
export type SaldoMove = (typeof SALDO_MOVES)[number];
export type SaldoReportDay = { day: string } & Record<SaldoMove, number>;

export interface SaldoBalanceReport {
  opening_cents: number;
  closing_cents: number;
  /** The part of the closing balance customers paid for; the rest is bonus. */
  closing_paid_cents: number;
  /** Off the balances and not yet with its customer, as of now whatever the period. */
  owed_now_cents: number;
  days: SaldoReportDay[];
}

export const moveTotal = (report: SaldoBalanceReport, move: SaldoMove): number =>
  report.days.reduce((sum, day) => sum + day[move], 0);

/** Opening plus every movement is the closing balance, or the report is not shown. */
function addsUp(report: SaldoBalanceReport): boolean {
  return report.opening_cents + SALDO_MOVES.reduce((sum, move) => sum + moveTotal(report, move), 0) === report.closing_cents;
}

export async function readSaldoBalanceReport(db: SaldoDb, restaurantId: string, from: Date, to: Date): Promise<SaldoBalanceReport> {
  const found = await callSaldo<SaldoBalanceReport>(db, "saldo_balance_report_v1",
    { p_restaurant: restaurantId, p_from: from.toISOString(), p_to: to.toISOString() });
  if (!found.ok) throw new Error(`Could not read the balance report: ${found.refusal ?? found.error}`);
  if (!addsUp(found.data)) throw new Error("Could not read the balance report: its movements do not add up");
  return found.data;
}

/** The start of the month after the one `start` opens. */
const nextMonth = (start: Date, timeZone: string): Date => startOfLocalMonth(new Date(start.getTime() + 32 * 86_400_000), timeZone);

/** This month and the eleven before it, newest first, as "2026-12". */
export function reportMonths(now: Date, timeZone: string): string[] {
  const months: string[] = [];
  for (let at = now; months.length < 12; at = new Date(startOfLocalMonth(at, timeZone).getTime() - 86_400_000)) {
    months.push(localDayKey(at, timeZone).slice(0, 7));
  }
  return months;
}

/** One local month's bounds; null for anything that is not a month that has begun. */
export function monthRange(month: string | null, now: Date, timeZone: string): { from: Date; to: Date } | null {
  if (!month || !/^20\d{2}-(0[1-9]|1[0-2])$/.test(month) || month > localDayKey(now, timeZone).slice(0, 7)) return null;
  // The 15th is inside the month on every clock.
  const from = startOfLocalMonth(new Date(`${month}-15T12:00:00Z`), timeZone);
  return { from, to: nextMonth(from, timeZone) };
}

/** One row per day with a movement, each with its running balance; amounts in pesos. */
export function saldoReportCsv(report: SaldoBalanceReport): string {
  // A number, not text: the invoice cell would mark a negative amount as a formula.
  const pesos = (cents: number): string => (cents / 100).toFixed(2);
  let balance = report.opening_cents;
  const rows = report.days.map(day => {
    const opening = balance;
    balance += SALDO_MOVES.reduce((sum, move) => sum + day[move], 0);
    return [invoiceCsvCell(day.day), pesos(opening), ...SALDO_MOVES.map(move => pesos(day[move])), pesos(balance)];
  });
  const total = [invoiceCsvCell("total"), pesos(report.opening_cents), ...SALDO_MOVES.map(move => pesos(moveTotal(report, move))), pesos(report.closing_cents)];
  const apart = [["closing_paid", pesos(report.closing_paid_cents)], ["closing_bonus", pesos(report.closing_cents - report.closing_paid_cents)],
    ["owed_to_customers_today", pesos(report.owed_now_cents)]].map(([name, amount]) => [invoiceCsvCell(name), amount]);
  const head = ["day", "opening", ...SALDO_MOVES, "closing"].map(invoiceCsvCell);
  return "\uFEFF" + [head, ...rows, total, [], ...apart].map(row => row.join(",")).join("\r\n") + "\r\n";
}
