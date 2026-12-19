/**
 * Why a Saldo primitive said no. Every writer in schema.sql ("Saldo, PR 2 of
 * 6") raises `saldo_refused:<code>`; this is the list of codes, so a route
 * can map each to its own message instead of a 500.
 */
export const SALDO_REFUSALS = [
  "client_key", // the idempotency key is missing or not 8 to 200 characters
  "key_reused", // the same key arrived with different details
  "unavailable", // the tier, the switch, a locked plan, closing, or not MXN
  "plan", // switching on a tier that does not include saldo
  "role", // the login is not a manager or owner (the owner, for configure)
  "card", // the card is not this restaurant's, or the account has none
  "account", // the account is not this restaurant's
  "terms", // no accepted terms on the account before a load
  "channel",
  "cashier", // a till load without an allowed cashier, or an online one with one
  "expiry", // a reservation or hold that expires in the past or too far ahead
  "amount",
  "frozen", // the account is frozen: no load, bonus, hold or spend
  "credential", // the QR's digest is not the card's current one
  "insufficient", // not enough available (posted minus active holds and what a dispute froze)
  "hold",
  "hold_expired",
  "hold_amount",
  "reservation",
  "reservation_cancelled",
  "already_posted",
  "already_frozen",
  "already_active",
  "not_frozen", // a reissue needs the account frozen first
  "same_approver", // a reissue needs two different people
  "evidence", // a reissue needs a funding evidence reference
  "reason",
  "enabled",
  "caps",
  "cap_load", // over the per-load cap
  "cap_balance", // posted + pending + amount over the balance cap
  "cap_card_24h", // over the card's gross loads in a rolling 24 hours
  "cap_venue_exposure", // over the restaurant's total outstanding saldo
  "cap_venue_24h", // over the restaurant's loads in a rolling 24 hours
  "cap_cashier", // over one cashier's loads in a rolling 24 hours
  // Loads (PR 3 of 6)
  "stripe_account", // an online load where the restaurant has no connected Stripe account
  "funding", // the funding is not this restaurant's, or its attempt is malformed
  "funding_mismatch", // what Stripe reports does not match the saved attempt
  "funding_settled", // binding a session to an attempt already settled
  "rail", // a till load that is neither cash nor terminal
  "shift", // a cash load with no open shift
  "shift_currency", // a cash load into a drawer that is not MXN
  "terminal_ref", // a terminal load without a voucher reference (or a cash load with one)
  "terminal_ref_used", // that voucher reference already loaded saldo here
  "obligation", // the refund obligation is not this restaurant's
  "refund_mismatch", // the refund Stripe answered is not the obligation's
  // Spending (PR 4 of 6)
  "order", // an order is not here, not at that table, or no longer owed
  "on_account", // an order on a customer's open account
  "pickup", // an order ahead: prepaid online before it is made
  "currency", // an order or a restaurant that does not sell in MXN
  "paying", // a card page is open on these orders
  "split", // a bill being divided into parts
  "review", // money on these orders a person must attribute first
  "quote", // the quote is not this restaurant's, or is for another kind of sale
  "quote_stale", // the orders changed since the quote
  "quote_expired", // older than the two hours a sale may take
  "quote_cancelled",
  "quote_settled", // cancelling a quote that is already a sale
  "pos_ref", // the till's reference already belongs to a sale
  "rest_tender", // the other tender is missing, or given when nothing is left to pay
  "tip_tender", // a tip is paid with something other than saldo
  "online_mixed", // the balance does not cover it, and the rest cannot go to an online card
  "return_unmatched", // saldo money given back that does not match its own spend, lots or credit
  // Refunding a top-up (PR 5b)
  "deposit", // the top-up was never credited: there is nothing on the balance to give back
  "refund_over_left", // more than what is left of that top-up
  "drawer", // more cash than the open drawer holds
  "refund", // the refund is not this restaurant's, or none was named
  "refund_action", // settling a failed refund some way other than retry, cash or terminal
  "refund_unknown", // Stripe has not said how the last attempt ended, so nothing else may pay it
  "refund_settled", // the money already went back
  "disputed", // the top-up's charge is under an open dispute: the bank decides who gets the money
  "charge_returned", // Stripe already took back or returned that much of the top-up's charge (PR 5c)
  // A case in review, settled by the platform admin (PR 6)
  "clawback", // the case is not this restaurant's
  "outcome", // neither taken nor returned
  "note", // no reason given, or too long
  "not_in_review", // settled already, by Stripe or by someone else
  "evidence_moved", // Stripe reported something since the admin looked
  "refund_attempt", // the attempt is not this restaurant's
  // A lost card, changed by two people
  "card_request", // the request is not this restaurant's, or asks for something else
  "request_pending", // this account already has a request waiting
  "request_decided", // someone already decided it
  "card_has_balance", // deleting a card that still holds saldo
  "restaurant_has_balance",
] as const;

export type SaldoRefusal = (typeof SALDO_REFUSALS)[number];

const PATTERN = /saldo_refused:([a-z_0-9]+)/;

/** The refusal a database error carries, or null when it is some other failure. */
export function saldoRefusal(error: { message?: string } | null | undefined): SaldoRefusal | null {
  const code = error?.message?.match(PATTERN)?.[1];
  return code && (SALDO_REFUSALS as readonly string[]).includes(code) ? (code as SaldoRefusal) : null;
}
