import { callSaldo, type SaldoDb } from "./call";
import type { SaldoResult } from "./types";

interface StuckCase {
  id: string;
  restaurant_id: string;
  restaurant: string;
  created_at: string;
  livemode: boolean;
  stripe_account: string;
  /** The dispute, or the payment whose refunds could not be read. */
  stripe_id: string;
  topup_cents: number;
}

/** A chargeback whose figures contradict its top-up. */
export interface StuckDispute extends StuckCase {
  kind: "dispute";
  provider_status: string;
  /** In the currency's smallest unit, as Stripe gives it. */
  disputed_minor: number;
  currency: string;
  frozen_cents: number;
  shortfall_cents: number;
  /** Net of every balance movement Stripe lists: below zero, it took money. */
  moved: { currency: string; amount_minor: number }[];
  /** Fingerprint of those facts: settling with another one is refused. */
  evidence: string;
}

/** A charge the recovery job could not read three times in a row. */
export interface StuckCharge extends StuckCase { kind: "charge" }
export type SaldoStuckCase = StuckDispute | StuckCharge;

const LIMIT = 200;

export async function readStuckCases(db: SaldoDb): Promise<SaldoStuckCase[]> {
  const found = await callSaldo<SaldoStuckCase[]>(db, "saldo_stuck_cases_v1", { p_limit: LIMIT });
  if (!found.ok) throw new Error(`Could not read the stuck Saldo cases: ${found.refusal ?? found.error}`);
  return found.data;
}

/** `taken`: the bank kept the money. `returned`: it came back, or never left. */
export type StuckOutcome = "taken" | "returned";

export function resolveDispute(db: SaldoDb, restaurantId: string, caseId: string, outcome: StuckOutcome, evidence: string,
  note: string, adminId: string): Promise<SaldoResult<{ status: string; replayed: boolean }>> {
  return callSaldo(db, "saldo_resolve_clawback_v1", { p_restaurant: restaurantId, p_clawback: caseId, p_outcome: outcome,
    p_evidence: evidence, p_note: note, p_actor: adminId });
}

/** Hand a charge back to the recovery job. False when it was not waiting for a person. */
export const retryCharge = (db: SaldoDb, restaurantId: string, readId: string): Promise<SaldoResult<boolean>> =>
  callSaldo(db, "saldo_retry_charge_read_v1", { p_restaurant: restaurantId, p_read: readId });
