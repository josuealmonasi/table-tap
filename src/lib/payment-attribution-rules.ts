/**
 * What the attribution route accepts, in one place so the screen that builds
 * the request can say why it would be refused before anybody presses Assign.
 * The screen once let a manager press Assign with every row empty, or a tip
 * larger than its row, and the route answered a bare "invalid request".
 */
export const MIN_ATTRIBUTION_EVIDENCE = 8;
export const MAX_ATTRIBUTION_ENTRIES = 100;

export interface AttributionEntry { orderId: string; amount: number; tip: number }

/** Why one row would be refused, or null when the route would accept it. */
export function attributionEntryProblem(e: { amount: number; tip: number }): "amount" | "tip" | "tipOverAmount" | null {
  if (!Number.isFinite(e.amount) || e.amount <= 0) return "amount";
  if (!Number.isFinite(e.tip) || e.tip < 0) return "tip";
  if (e.tip > e.amount) return "tipOverAmount";
  return null;
}

export function attributionEvidenceOk(evidence: string): boolean {
  return evidence.trim().length >= MIN_ATTRIBUTION_EVIDENCE;
}

export function attributionEntriesOk(entries: AttributionEntry[]): boolean {
  return entries.length > 0 && entries.length <= MAX_ATTRIBUTION_ENTRIES
    && entries.every(e => typeof e.orderId === "string" && attributionEntryProblem(e) === null);
}

/** Money in whole cents, so 0.1 + 0.2 never fails to equal 0.3. */
export const toCents = (n: number): number => Math.round(n * 100);

/** What the receipt still has to place: SQL refuses anything but all of it. */
export interface AttributionRemaining { amount: number; tip: number }

/**
 * How far the typed rows are from the whole remaining receipt, in cents
 * (positive: still to assign; negative: too much). `attribute_payment()`
 * refuses unless both are zero (sweep-live 10).
 */
export function attributionGap(entries: AttributionEntry[], remaining: AttributionRemaining): { amount: number; tip: number } {
  const sum = (pick: (e: AttributionEntry) => number) => entries.reduce((s, e) => s + toCents(pick(e)), 0);
  return { amount: toCents(remaining.amount) - sum(e => e.amount), tip: toCents(remaining.tip) - sum(e => e.tip) };
}

/** A row above what its order can still take: SQL counts every earlier allocation, returned ones too. */
export function overCapacity(amount: number, capacity: number): boolean {
  return toCents(amount) > toCents(capacity);
}
