import { callSaldo, type SaldoDb } from "./call";
import type { SaldoCaps, SaldoResult, SaldoSettings, SaldoStatus } from "./types";

/**
 * Staff decisions on Saldo (schema.sql, "Saldo, PR 2 of 6"). Each takes the
 * acting login's user id and checks its role in SQL, under the money lock;
 * each writes a `saldo_audit` row and is idempotent on `clientKey`.
 */

interface Frozen {
  account_id: string;
  status: SaldoStatus;
  replayed: boolean;
}

/** A manager or owner freezes an account when its card is reported lost. */
export function freezeAccount(db: SaldoDb, restaurantId: string, accountId: string, actorId: string,
  reason: string, clientKey: string): Promise<SaldoResult<Frozen>> {
  return callSaldo(db, "saldo_freeze_v1", { p_restaurant: restaurantId, p_account: accountId, p_actor: actorId,
    p_reason: reason, p_client_key: clientKey });
}

/**
 * For a card that turned up again. Needs a second, different manager or owner
 * (`approverId`). A card that did not turn up is reissued instead.
 */
export function unfreezeAccount(db: SaldoDb, restaurantId: string, accountId: string, actorId: string,
  approverId: string, reason: string, clientKey: string): Promise<SaldoResult<Frozen>> {
  return callSaldo(db, "saldo_unfreeze_v1", { p_restaurant: restaurantId, p_account: accountId, p_actor: actorId,
    p_approver: approverId, p_reason: reason, p_client_key: clientKey });
}

export interface Reissue {
  accountId: string;
  /** Who asks: a manager or owner. */
  actorId: string;
  /** Who approves: a different manager or owner. */
  approverId: string;
  /** The funding evidence the claimant showed: a receipt folio, a terminal reference. */
  evidenceRef: string;
  reason: string;
}

/**
 * A new QR for the same account, its card frozen first. The old code stops
 * working in the same transaction; the journal, lots and 24-hour history are
 * untouched, and the account is active again. `code` is the new bearer
 * credential: hand it to the customer, never log it.
 */
export function reissueCard(db: SaldoDb, restaurantId: string, reissue: Reissue, clientKey: string):
  Promise<SaldoResult<{ account_id: string; card_id: string; code: string; replayed: boolean }>> {
  return callSaldo(db, "saldo_reissue_card_v1", { p_restaurant: restaurantId, p_account: reissue.accountId,
    p_actor: reissue.actorId, p_approver: reissue.approverId, p_evidence_ref: reissue.evidenceRef,
    p_reason: reissue.reason, p_client_key: clientKey });
}

/**
 * The owner's switch and caps. `caps` names only what changes; null keeps
 * them. Switching on needs a tier with saldo and MXN.
 */
export function configureSaldo(db: SaldoDb, restaurantId: string, ownerId: string, enabled: boolean,
  caps: Partial<SaldoCaps> | null, clientKey: string):
  Promise<SaldoResult<{ settings: SaldoSettings; replayed: boolean }>> {
  return callSaldo(db, "saldo_configure_v1", { p_restaurant: restaurantId, p_actor: ownerId, p_enabled: enabled,
    p_caps: caps, p_client_key: clientKey });
}
