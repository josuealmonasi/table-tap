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
