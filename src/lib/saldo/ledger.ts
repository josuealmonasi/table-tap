import { callSaldo, type SaldoDb } from "./call";
import type {
  SaldoBalance, SaldoEntry, SaldoHold, SaldoLoadChannel, SaldoReservation, SaldoResult, SaldoSource,
} from "./types";

/**
 * The Saldo ledger's primitives, for PR 3 (loads) and PR 4 (spend). Each is
 * one SQL function (schema.sql, "Saldo, PR 2 of 6") that takes the restaurant
 * money lock, re-reads everything under it, and is idempotent on `clientKey`:
 * the same key with the same details answers the first result
 * (`replayed: true`); the same key with other details is refused
 * (`key_reused`). Server only: `db` is the service-role client.
 *
 * Loads are two steps: `reserveLoad` before the money is taken (every cap is
 * checked here, and the reservation holds the headroom), `postLoad` once the
 * money is proven, or `cancelLoad` when it will not come. Spending is
 * `debit`, optionally capturing a `placeHold` made earlier for the same sale.
 */

/** May new saldo be issued here now (tier, switch, plan not locked, not closing, MXN)? */
export async function saldoAvailable(db: SaldoDb, restaurantId: string): Promise<boolean> {
  const { data, error } = await db.rpc("saldo_available_v1", { p_restaurant: restaurantId });
  return !error && data === true;
}

export function readBalance(db: SaldoDb, restaurantId: string, accountId: string): Promise<SaldoResult<SaldoBalance>> {
  return callSaldo(db, "saldo_balance_v1", { p_restaurant: restaurantId, p_account: accountId });
}

/** The card's account, opened on first use. Only where saldo is available. */
export function openAccount(db: SaldoDb, restaurantId: string, cardId: string):
  Promise<SaldoResult<{ account_id: string; created: boolean }>> {
  return callSaldo(db, "saldo_open_account_v1", { p_restaurant: restaurantId, p_card: cardId });
}

/** Record the terms the customer accepted; a load needs one on the account. */
export function acceptTerms(db: SaldoDb, restaurantId: string, accountId: string,
  terms: { version: string; textHash: string }, clientKey: string):
  Promise<SaldoResult<{ acceptance_id: string; replayed: boolean }>> {
  return callSaldo(db, "saldo_accept_terms_v1", { p_restaurant: restaurantId, p_account: accountId,
    p_version: terms.version, p_text_hash: terms.textHash, p_client_key: clientKey });
}

export interface ReserveLoad {
  accountId: string;
  amountCents: number;
  channel: SaldoLoadChannel;
  /** The cashier's user id for a cash or terminal load; null online. */
  cashierId: string | null;
  /** When the reservation stops holding headroom; at most 24 hours ahead. */
  expiresAt: string;
}

export function reserveLoad(db: SaldoDb, restaurantId: string, load: ReserveLoad, clientKey: string):
  Promise<SaldoResult<SaldoReservation>> {
  return callSaldo(db, "saldo_reserve_load_v1", { p_restaurant: restaurantId, p_account: load.accountId,
    p_amount_cents: load.amountCents, p_channel: load.channel, p_cashier: load.cashierId,
    p_expires_at: load.expiresAt, p_client_key: clientKey });
}

/** Credit a reserved load once its money is proven; `source` is that proof, unique. */
export function postLoad(db: SaldoDb, restaurantId: string, reservationId: string, source: SaldoSource,
  actor: string | null, clientKey: string): Promise<SaldoResult<SaldoEntry>> {
  return callSaldo(db, "saldo_post_load_v1", { p_restaurant: restaurantId, p_reservation: reservationId,
    p_source_type: source.type, p_source_ref: source.ref, p_actor: actor, p_client_key: clientKey });
}

export function cancelLoad(db: SaldoDb, restaurantId: string, reservationId: string, reason: string):
  Promise<SaldoResult<{ reservation_id: string; status: "cancelled" }>> {
  return callSaldo(db, "saldo_cancel_load_v1", { p_restaurant: restaurantId, p_reservation: reservationId,
    p_reason: reason });
}

/** Promotion credit: no cash value, spent before paid value. */
export function postBonus(db: SaldoDb, restaurantId: string, accountId: string, amountCents: number,
  source: SaldoSource, actor: string | null, clientKey: string): Promise<SaldoResult<SaldoEntry>> {
  return callSaldo(db, "saldo_post_bonus_v1", { p_restaurant: restaurantId, p_account: accountId,
    p_amount_cents: amountCents, p_source_type: source.type, p_source_ref: source.ref, p_actor: actor,
    p_client_key: clientKey });
}

export interface PlaceHold {
  accountId: string;
  /** The keyed digest of the QR the customer showed (the card's credential). */
  credentialDigest: string;
  amountCents: number;
  /** At most two hours ahead. */
  expiresAt: string;
  source: SaldoSource;
}

export function placeHold(db: SaldoDb, restaurantId: string, hold: PlaceHold, clientKey: string):
  Promise<SaldoResult<SaldoHold>> {
  return callSaldo(db, "saldo_place_hold_v1", { p_restaurant: restaurantId, p_account: hold.accountId,
    p_digest: hold.credentialDigest, p_amount_cents: hold.amountCents, p_expires_at: hold.expiresAt,
    p_source_type: hold.source.type, p_source_ref: hold.source.ref, p_client_key: clientKey });
}

export function releaseHold(db: SaldoDb, restaurantId: string, holdId: string):
  Promise<SaldoResult<{ hold_id: string; status: SaldoHold["status"] }>> {
  return callSaldo(db, "saldo_release_hold_v1", { p_restaurant: restaurantId, p_hold: holdId });
}

export interface Debit {
  accountId: string;
  credentialDigest: string;
  amountCents: number;
  /** An active hold of exactly this amount to capture, or null. */
  holdId: string | null;
  /** The sale this pays (PR 4: its payment); a source debits once. */
  source: SaldoSource;
  actor: string | null;
}

export function debit(db: SaldoDb, restaurantId: string, spend: Debit, clientKey: string):
  Promise<SaldoResult<SaldoEntry>> {
  return callSaldo(db, "saldo_debit_v1", { p_restaurant: restaurantId, p_account: spend.accountId,
    p_digest: spend.credentialDigest, p_amount_cents: spend.amountCents, p_hold: spend.holdId,
    p_source_type: spend.source.type, p_source_ref: spend.source.ref, p_actor: spend.actor, p_client_key: clientKey });
}
