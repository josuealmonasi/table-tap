/**
 * How many ways a table may divide its bill.
 *
 * Pure, and in a file of its own so the diner's phone can consult it: the rule
 * belongs to both the screen and the split routes.
 */

/** The share bounds also enforced by `bill_splits.shares` in the database. */
export const MIN_SHARES = 2;
export const MAX_SHARES = 20;

/** Legacy claims need one phone per share. Slot splits need one cent per share. */
export function shareChoices(ceiling: number): number[] {
  const top = Math.min(ceiling, MAX_SHARES);
  if (top < MIN_SHARES) return [];
  return Array.from({ length: top - MIN_SHARES + 1 }, (_, i) => i + MIN_SHARES);
}
