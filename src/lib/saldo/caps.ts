import type { SaldoCaps } from "./types";

/** What each cap may be, the same numbers `saldo_settings` checks. Centavos, but for the count. */
export const SALDO_CAP_BOUNDS: Record<keyof SaldoCaps, [min: number, max: number]> = {
  max_load_cents: [100, 100_000],
  max_balance_cents: [100, 200_000],
  max_card_loads_24h_cents: [100, 200_000],
  venue_max_exposure_cents: [100, 100_000_000],
  venue_max_loads_24h_cents: [100, 50_000_000],
  cashier_max_loads_24h_cents: [100, 5_000_000],
  cashier_max_loads_24h_count: [1, 500],
};

export const SALDO_CAP_KEYS = Object.keys(SALDO_CAP_BOUNDS) as (keyof SaldoCaps)[];

/** Every cap, each a whole number within its bounds and one top-up within the balance, or null. */
export function readCaps(value: unknown): SaldoCaps | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const given = value as Record<string, unknown>;
  if (Object.keys(given).length !== SALDO_CAP_KEYS.length) return null;
  const fits = SALDO_CAP_KEYS.every(key => {
    const cap = given[key];
    return Number.isSafeInteger(cap) && (cap as number) >= SALDO_CAP_BOUNDS[key][0] && (cap as number) <= SALDO_CAP_BOUNDS[key][1];
  });
  const caps = given as unknown as SaldoCaps;
  return fits && caps.max_load_cents <= caps.max_balance_cents ? caps : null;
}
