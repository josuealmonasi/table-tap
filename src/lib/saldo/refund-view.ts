/** What the refund screen shows, as POST /api/saldo/refund/read answers it. */
export interface SaldoTopup {
  fundingId: string;
  createdAt: string;
  rail: "stripe_checkout" | "cash" | "terminal";
  amountCents: number;
  /** What can still be given back: unspent, and not set aside in a sale under way. */
  leftCents: number;
  /** Already taken off the balance to give back, whether or not it arrived yet. */
  givenBackCents: number;
}

/** Money already owed to a customer that has not reached them. */
export interface SaldoDebt {
  /** A refund asked for here, or a captured top-up that never reached the balance. */
  kind: "refund" | "obligation";
  id: string;
  amountCents: number;
  createdAt: string;
  /** False while Stripe may still send it: paying it another way could pay twice. */
  canSettle: boolean;
}

export interface SaldoRefundRead {
  debts: SaldoDebt[];
  moreDebts: boolean;
  /** Absent when no card was asked for; null when that card has no balance account. */
  account?: { frozen: boolean; availableCents: number; topups: SaldoTopup[]; moreTopups: boolean } | null;
}

/** One request to give money back, resent word for word while its answer is unknown. */
export interface SaldoRefundRequest {
  path: "/api/saldo/refund" | "/api/saldo/refund/settle";
  body: Record<string, string | number>;
  amountCents: number;
}
