// The bounds of a stamp adjustment (backlog 115), shared by the form and the
// route. The database checks the same numbers (`loyalty_adjustments`).

/** The most stamps one adjustment moves, either way. */
export const MAX_ADJUST = 3;
/** A reason long enough to mean something, short enough for a log line. */
export const REASON_MIN = 3;
export const REASON_MAX = 120;

/** A whole number of stamps, one to three either way. */
export function adjustDelta(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value !== 0 && Math.abs(value) <= MAX_ADJUST ? value : null;
}

/** The raw balance after a change must fit the same range as loyalty_adjust_v1. */
export function allowedStampAdjustments(balance: number, goal: number): number[] {
  return Array.from({ length: 2 * MAX_ADJUST + 1 }, (_, i) => i - MAX_ADJUST)
    .filter(delta => adjustDelta(delta) !== null && balance + delta >= 0 && balance + delta <= goal);
}
