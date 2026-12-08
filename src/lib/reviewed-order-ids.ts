// The orders a collect request says its screen showed (sweep-bills 1).
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The order ids a collect request says it reviewed, or null when they are missing or malformed. */
export function reviewedOrderIds(value: unknown): string[] | null {
  // The staff bill reader pages through every unpaid order, so 500 refused a
  // real bill (reviewbills2). The cap only bounds a hostile body.
  if (!Array.isArray(value) || value.length > 5000 || !value.every(v => typeof v === "string" && UUID.test(v))) return null;
  return value as string[];
}
