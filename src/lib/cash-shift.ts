import type { OtherCurrencyTaking } from "@/lib/other-currency";
import type { CashMovement } from "@/lib/cash-drawer";

/**
 * A shift at the cash drawer, and what it should hold.
 *
 * Asked for by a café: open and close per shift, the counted cash entered
 * before the expected amount is revealed, a difference explained, the person
 * closing signing it off, and a trail of what happened to the money.
 *
 * What the drawer should hold is the opening, plus the cash taken during the
 * shift (net of cash handed back, exactly as the corte counts it), minus what
 * was taken out. Card and online money never sits in the drawer.
 *
 * Pure. The rows come from `cash_shifts`, `payments`, the activity log and
 * `cash_movements`.
 */

/** A row of `cash_shifts`. */
export interface CashShift {
  id: string;
  currency: string;
  opened_by: string;
  opened_at: string;
  opening_amount: number;
  closed_by: string | null;
  closed_at: string | null;
  counted_cash: number | null;
  expected_cash: number | null;
  difference: number | null;
  difference_note: string | null;
  explained_by: string | null;
}

/** A line of a shift's trail: what happened to the money, by whom, when. */
export interface TrailLine {
  entity: string;
  action: string;
  detail: string | null;
  actor_email: string | null;
  created_at: string;
}

/** A shift as the screens show it: its sum, its withdrawals, its trail. */
export interface ShiftView {
  shift: CashShift;
  sum: ShiftSum;
  withdrawals: CashMovement[];
  trail: TrailLine[];
  /** Cash taken in another currency while it was open: in the drawer, apart from its count. */
  otherCurrencies?: OtherCurrencyTaking[];
}

/** What the drawer holds during a shift, as the sum a person counts against. */
export interface ShiftSum {
  opening: number;
  /** Cash taken in the shift, net of cash handed back. */
  cashSales: number;
  /** Resolved receipts kept in the drawer, apart from sales. */
  unclassifiedCash?: number;
  unclassifiedCashByCurrency?: Record<string, number>;
  /** Saldo cash top-ups taken into the drawer: money in, never a sale. */
  saldoLoads?: number;
  /** Saldo cash handed back out of the drawer: not a withdrawal, nor off sales. */
  saldoRefunds?: number;
  /** The staff's tips inside cashSales: shown apart, never taken out of the count. */
  tips?: number;
  /** Tips paid to staff: already included in withdrawn, never subtracted twice. */
  tips_out?: number;
  withdrawn: number;
  expected: number;
}

/** Retained foreign cash is disclosed with foreign takings, outside expected. */
export function shiftOtherCurrencies(view: ShiftView): OtherCurrencyTaking[] {
  const lines = new Map((view.otherCurrencies ?? []).map(line => [line.currency, { ...line }]));
  for (const [currency, amount] of Object.entries(view.sum.unclassifiedCashByCurrency ?? {})) {
    if (currency === view.shift.currency || amount <= 0) continue;
    const line = lines.get(currency) ?? { currency, cash: 0, card: 0 };
    line.cash = Math.round((line.cash + amount) * 100) / 100;
    lines.set(currency, line);
  }
  return [...lines.values()].sort((a, b) => a.currency.localeCompare(b.currency));
}

/** Whether a closed shift still owes an explanation for its difference. */
export function needsExplanation(shift: CashShift): boolean {
  return shift.closed_at !== null && Math.abs(Number(shift.difference ?? 0)) >= 0.01 && !shift.difference_note;
}

/** A shift's explanation: trimmed, at most 280 characters, or nothing. */
export function shiftNote(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const note = raw.trim().slice(0, 280);
  return note || null;
}
