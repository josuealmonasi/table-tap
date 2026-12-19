import type { SaldoRefusal } from "./refusal";

/**
 * What the Saldo primitives answer (schema.sql, "Saldo, PR 2 of 6"). Money is
 * integer centavos, MXN only. A primitive either answers its data or names
 * why it refused; a failure that is not a refusal (the database is down, a
 * unique source already credited) is `error`, never guessed into a refusal.
 */
export type SaldoResult<T> =
  | { ok: true; data: T }
  | { ok: false; refusal: SaldoRefusal }
  | { ok: false; refusal: null; error: string };

export type SaldoStatus = "active" | "frozen";
export type SaldoLoadChannel = "online" | "cash" | "terminal";

/** An account as `saldo_balance_v1` reads it. Available = posted − held − disputed. */
export interface SaldoBalance {
  account_id: string;
  card_id: string | null;
  status: SaldoStatus;
  currency: "MXN";
  posted_cents: number;
  paid_cents: number;
  bonus_cents: number;
  held_cents: number;
  /** What an open dispute froze (PR 5c): on the balance, but not usable. */
  disputed_cents: number;
  pending_cents: number;
  available_cents: number;
}

/** One journal entry, as every credit and debit answers it. */
export interface SaldoEntry {
  entry_id: string;
  account_id: string;
  kind: "load" | "bonus" | "spend" | "return" | "refund" | "clawback" | "clawback_reversal";
  amount_cents: number;
  /** The paid part of the movement: positive on a load, ≤ 0 on a spend. */
  paid_cents: number;
  /** The bonus part: positive on a bonus, ≤ 0 on a spend (spent first). */
  bonus_cents: number;
  replayed: boolean;
}

export interface SaldoReservation {
  reservation_id: string;
  status: "pending" | "posted" | "cancelled";
  amount_cents: number;
  expires_at: string;
  replayed: boolean;
}

export interface SaldoHold {
  hold_id: string;
  status: "active" | "released" | "captured";
  amount_cents: number;
  expires_at: string;
  replayed: boolean;
}

/** What links a credit or debit to its evidence: unique per kind. */
export interface SaldoSource {
  type: string;
  ref: string;
}

/** The venue's caps, in centavos. Per-card caps cannot exceed the pilot's. */
export interface SaldoCaps {
  max_load_cents: number;
  max_balance_cents: number;
  max_card_loads_24h_cents: number;
  venue_max_exposure_cents: number;
  venue_max_loads_24h_cents: number;
  cashier_max_loads_24h_cents: number;
  cashier_max_loads_24h_count: number;
}

export interface SaldoSettings extends SaldoCaps {
  enabled: boolean;
}

/** The pilot's defaults, the same numbers `saldo_settings` starts with. */
export const SALDO_PILOT_CAPS: SaldoCaps = {
  max_load_cents: 100_000,
  max_balance_cents: 200_000,
  max_card_loads_24h_cents: 200_000,
  venue_max_exposure_cents: 5_000_000,
  venue_max_loads_24h_cents: 2_000_000,
  cashier_max_loads_24h_cents: 500_000,
  cashier_max_loads_24h_count: 20,
};
