const DAY = 86_400_000;
const MEXICO_CITY_OFFSET = 6 * 3_600_000;

function twoYearsAfter(now: number): number {
  const date = new Date(now);
  const month = date.getUTCMonth();
  date.setUTCFullYear(date.getUTCFullYear() + 2);
  if (date.getUTCMonth() !== month) date.setUTCDate(0);
  return date.getTime();
}

/** Calendar dates include the selected day in Mexico City. The API also accepts an ISO timestamp. */
export function planExtensionDate(value: unknown, now = Date.now()): string | null {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2}))?$/.test(value)) return null;
  const day = value.slice(0, 10);
  const midnight = Date.parse(day);
  if (!Number.isFinite(midnight) || new Date(midnight).toISOString().slice(0, 10) !== day) return null;
  const at = Math.floor(Date.parse(value.length === 10 ? `${day}T23:59:59-06:00` : value) / 1000) * 1000;
  return at > now && at <= twoYearsAfter(now) ? new Date(at).toISOString() : null;
}

export function planExtensionBounds(now = Date.now()): { min: string; max: string } {
  const localDay = (at: number) => new Date(at - MEXICO_CITY_OFFSET).toISOString().slice(0, 10);
  return { min: localDay(now + 1000), max: localDay(twoYearsAfter(now) - DAY + 1000) };
}
