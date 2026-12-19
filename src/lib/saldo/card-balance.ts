import type { SaldoDb } from "./call";
import { readBalance, saldoAvailable } from "./ledger";

/** A card's Saldo as its holder sees it on /rewards. */
export interface CardSaldo {
  /** Null when this card never had a balance. */
  availableCents: number | null;
  frozen: boolean;
  /** A new top-up would be accepted here now. */
  canTopUp: boolean;
  /** The receipt number staff ask for if the card is lost. */
  lastTopup: { folio: number; amountCents: number } | null;
}

/**
 * Null where there is nothing to show: no balance, and no way to make one. A
 * balance outlives the switch, so it shows with Saldo off. Once the account is
 * frozen the receipt number is kept back: whoever holds a lost card must not
 * learn from it what proves the balance is theirs.
 */
export async function cardSaldo(db: SaldoDb, restaurantId: string, cardId: string): Promise<CardSaldo | null> {
  const [available, venue, account] = await Promise.all([
    saldoAvailable(db, restaurantId),
    db.from("restaurants").select("stripe_account_id, stripe_charges_enabled").eq("id", restaurantId).maybeSingle(),
    db.from("saldo_accounts").select("id, status").eq("restaurant_id", restaurantId).eq("card_id", cardId).maybeSingle(),
  ]);
  if (venue.error || account.error) throw new Error("Could not read the card's balance account");
  const takesCards = Boolean(venue.data?.stripe_account_id && venue.data.stripe_charges_enabled);
  if (!account.data) return available && takesCards ? { availableCents: null, frozen: false, canTopUp: true, lastTopup: null } : null;

  const frozen = account.data.status === "frozen";
  const [balance, last] = await Promise.all([
    readBalance(db, restaurantId, account.data.id),
    db.from("saldo_fundings").select("folio, amount_cents").eq("restaurant_id", restaurantId).eq("account_id", account.data.id)
      .eq("status", "credited").order("credited_at", { ascending: false }).limit(1).maybeSingle(),
  ]);
  if (!balance.ok || last.error) throw new Error("Could not read the card's balance");
  return {
    availableCents: Number(balance.data.available_cents), frozen, canTopUp: available && takesCards && !frozen,
    lastTopup: last.data && !frozen ? { folio: Number(last.data.folio), amountCents: Number(last.data.amount_cents) } : null,
  };
}
