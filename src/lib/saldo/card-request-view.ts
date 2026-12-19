/** What the lost-card screen shows, and the four routes under /api/saldo/card answer. */
export type SaldoCardAction = "unfreeze" | "reissue";

/** How a customer without their card proves which balance is theirs. */
export type SaldoProof = "folio" | "terminal" | "code";

export interface SaldoLostAccount {
  accountId: string;
  frozen: boolean;
  availableCents: number;
  /** A request is waiting: no second one can be made. */
  waiting: boolean;
  /** The top-up the receipt names; null when the card itself was read. */
  topup: { fundingId: string; folio: number; amountCents: number; createdAt: string } | null;
}

export interface SaldoCardRequest {
  id: string;
  action: SaldoCardAction;
  reason: string;
  folio: number | null;
  createdAt: string;
  /** The login that asked; null for the owner, or someone no longer on the team. */
  askedBy: string | null;
  /** Asked by whoever is looking: they can withdraw it, never approve it. */
  mine: boolean;
  /** Approved by whoever is looking minutes ago: they can still see the new card. */
  approved: boolean;
}
