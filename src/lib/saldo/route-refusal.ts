import type { NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import type { SaldoRefusal } from "./refusal";

/** A load refusal as a route answers it: its message key and status. */
const LOAD_REFUSALS: Partial<Record<SaldoRefusal, [string, number]>> = {
  unavailable: ["apiErr.saldoUnavailable", 409],
  frozen: ["apiErr.saldoFrozen", 409],
  credential: ["apiErr.saldoCardUnknown", 404],
  account: ["apiErr.saldoCardUnknown", 404],
  card: ["apiErr.saldoCardUnknown", 404],
  terms: ["apiErr.saldoTerms", 409],
  cap_load: ["apiErr.saldoCapLoad", 409],
  cap_balance: ["apiErr.saldoCapBalance", 409],
  cap_card_24h: ["apiErr.saldoCapDaily", 409],
  cap_venue_exposure: ["apiErr.saldoCapVenue", 409],
  cap_venue_24h: ["apiErr.saldoCapVenue", 409],
  cap_cashier: ["apiErr.saldoCapCashier", 409],
  cashier: ["apiErr.forbidden", 403],
  shift: ["apiErr.saldoNoShift", 409],
  shift_currency: ["apiErr.saldoShiftCurrency", 409],
  terminal_ref: ["apiErr.saldoTerminalRef", 400],
  terminal_ref_used: ["apiErr.saldoTerminalRefUsed", 409],
  stripe_account: ["apiErr.saldoNoCards", 409],
  key_reused: ["apiErr.saldoRetryChanged", 409],
  client_key: ["apiErr.saldoFailed", 400],
};

/** A spend refusal as a route answers it. */
const SPEND_REFUSALS: Partial<Record<SaldoRefusal | "offline", [string, number]>> = {
  offline: ["apiErr.saldoSpendOffline", 409],
  role: ["apiErr.forbidden", 403],
  frozen: ["apiErr.saldoFrozen", 409],
  credential: ["apiErr.saldoCardUnknown", 404],
  account: ["apiErr.saldoCardUnknown", 404],
  card: ["apiErr.saldoCardUnknown", 404],
  insufficient: ["apiErr.saldoInsufficient", 409],
  hold_expired: ["apiErr.saldoHoldExpired", 409],
  amount: ["apiErr.saldoSpendAmount", 400],
  order: ["apiErr.saldoBillChanged", 409],
  quote_stale: ["apiErr.saldoBillChanged", 409],
  quote: ["apiErr.saldoQuoteGone", 409],
  quote_expired: ["apiErr.saldoQuoteGone", 409],
  quote_cancelled: ["apiErr.saldoQuoteGone", 409],
  hold: ["apiErr.saldoQuoteGone", 409],
  quote_settled: ["apiErr.saldoQuoteSettled", 409],
  pos_ref: ["apiErr.retryConflict", 409],
  on_account: ["apiErr.saldoOnAccount", 409],
  pickup: ["apiErr.saldoPickup", 409],
  currency: ["apiErr.saldoCurrency", 409],
  paying: ["apiErr.accountBillPaying", 409],
  split: ["apiErr.saldoSplit", 409],
  review: ["apiErr.attributionRequired", 409],
  rest_tender: ["apiErr.saldoRestTender", 400],
  tip_tender: ["apiErr.saldoTipTender", 409],
  online_mixed: ["apiErr.saldoOnlineMixed", 409],
  return_unmatched: ["apiErr.saldoReturnUnmatched", 409],
  key_reused: ["apiErr.saldoSpendRetryChanged", 409],
  client_key: ["apiErr.saldoSpendFailed", 400],
};

/** A refusal to give a top-up back, or to settle a failed refund, as a route answers it. */
const REFUND_REFUSALS: Partial<Record<SaldoRefusal, [string, number]>> = {
  role: ["apiErr.forbidden", 403],
  funding: ["apiErr.saldoRefundDeposit", 404],
  deposit: ["apiErr.saldoRefundNotCredited", 409],
  amount: ["apiErr.saldoRefundAmount", 400],
  refund_over_left: ["apiErr.saldoRefundOverLeft", 409],
  insufficient: ["apiErr.saldoRefundHeld", 409],
  shift: ["apiErr.saldoRefundNoShift", 409],
  shift_currency: ["apiErr.saldoRefundShiftCurrency", 409],
  drawer: ["apiErr.saldoRefundDrawer", 409],
  terminal_ref: ["apiErr.saldoRefundTerminalRef", 400],
  terminal_ref_used: ["apiErr.saldoRefundTerminalRefUsed", 409],
  refund: ["apiErr.saldoRefundGone", 404],
  obligation: ["apiErr.saldoRefundGone", 404],
  refund_action: ["apiErr.saldoRefundAction", 400],
  refund_unknown: ["apiErr.saldoRefundUnknown", 409],
  refund_settled: ["apiErr.saldoRefundSettled", 409],
  disputed: ["apiErr.saldoRefundDisputed", 409],
  charge_returned: ["apiErr.saldoRefundChargeReturned", 409],
  key_reused: ["apiErr.saldoRefundRetryChanged", 409],
  client_key: ["apiErr.saldoRefundFailed", 400],
};

/** A refusal about a lost card, as a route answers it. */
const CARD_REFUSALS: Partial<Record<SaldoRefusal, [string, number]>> = {
  role: ["apiErr.forbidden", 403],
  account: ["apiErr.saldoCardNotFound", 404],
  card: ["apiErr.saldoCardGone", 409],
  already_frozen: ["apiErr.saldoCardAlreadyFrozen", 409],
  not_frozen: ["apiErr.saldoCardNotFrozen", 409],
  same_approver: ["apiErr.saldoCardSamePerson", 409],
  evidence: ["apiErr.saldoCardEvidence", 400],
  reason: ["apiErr.saldoCardReason", 400],
  card_request: ["apiErr.saldoCardRequestGone", 404],
  request_pending: ["apiErr.saldoCardPending", 409],
  request_decided: ["apiErr.saldoCardDecided", 409],
  key_reused: ["apiErr.saldoCardRetryChanged", 409],
  client_key: ["apiErr.saldoCardFailed", 400],
};

/** The answer for a refused lost-card step, with its code beside it like a load's. */
export async function cardRefusal(refusal: SaldoRefusal | null): Promise<NextResponse> {
  const known = refusal ? CARD_REFUSALS[refusal] : undefined;
  if (!known) return await apiError("apiErr.saldoCardFailed", 500);
  return await apiError(known[0], known[1], undefined, { refusal });
}

/** The answer for a refused refund, with its code beside it like a load's. */
export async function refundRefusal(refusal: SaldoRefusal | null): Promise<NextResponse> {
  const known = refusal ? REFUND_REFUSALS[refusal] : undefined;
  if (!known) return await apiError("apiErr.saldoRefundFailed", 500);
  return await apiError(known[0], known[1], undefined, { refusal });
}

/** The answer for a refused spend, with its code beside it like a load's. */
export async function spendRefusal(refusal: SaldoRefusal | "offline" | null): Promise<NextResponse> {
  const known = refusal ? SPEND_REFUSALS[refusal] : undefined;
  if (!known) return await apiError("apiErr.saldoSpendFailed", 500);
  return await apiError(known[0], known[1], undefined, { refusal });
}

/**
 * The answer for a refused load: the reason in the caller's language, and the
 * refusal code beside it (`refusal`) so a screen and the api gate can tell one
 * 409 from another. Anything unlisted is a failure of ours, never the caller's.
 */
export async function loadRefusal(refusal: SaldoRefusal | "offline" | null): Promise<NextResponse> {
  if (refusal === "offline") return await apiError("apiErr.saldoOffline", 409, undefined, { refusal });
  const known = refusal ? LOAD_REFUSALS[refusal] : undefined;
  if (!known) return await apiError("apiErr.saldoFailed", 500);
  return await apiError(known[0], known[1], undefined, { refusal });
}
