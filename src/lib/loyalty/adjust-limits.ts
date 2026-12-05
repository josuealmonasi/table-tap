// The bounds of a stamp adjustment (backlog 115), shared by the form and the
// route. The database checks the same numbers (`loyalty_adjustments`).

/** The most stamps one adjustment moves, either way. */
export const MAX_ADJUST = 3;
/** A reason long enough to mean something, short enough for a log line. */
export const REASON_MIN = 3;
export const REASON_MAX = 120;
