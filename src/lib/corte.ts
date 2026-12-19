import type { OtherCurrencyTaking } from "@/lib/other-currency";
import { parseLogDetail } from "@/lib/log-detail";
import { EMPTY_TILL, tillFrom, type PaymentLine, type Till } from "@/lib/till";
import { round2 } from "@/lib/money";

/**
 * The register close — a "corte de caja".
 *
 * At the end of a day or a shift somebody counts the drawer against what the
 * system says was taken. That is a per-person question, not a per-restaurant
 * one: each till is counted by the person who filled it, and a single day
 * total cannot tell you which drawer is short.
 *
 * So this groups the day's payments by who took them, splits cash from card —
 * only cash has to physically match — and states separately what never
 * arrived: bills written off and discounts given. A corte that shows only what
 * came in cannot be reconciled against a night where somebody walked out.
 *
 * It reads from two places, because they are two different facts. Money that
 * ARRIVED is `payments`, where the amount is a number and the method is one of
 * three words the database constrains. Money that never arrived cannot be in a
 * payments table at all. Write-offs come from activity; the page supplies
 * discounts from durable order snapshots and transactional redemptions.
 *
 * It will not always match the revenue tiles beside it, and that is correct.
 * The tiles date ordinary orders by creation and tabs by collection. A corte
 * counts money recorded during the shift. A table that ordered at 23:50 and settled at 00:05 belongs
 * to yesterday's sales and to today's drawer — which is exactly what the person
 * counting that drawer needs it to do.
 */

/** A row of `payments`, with the staff member who took it. */
export interface CortePayment extends PaymentLine {
  actor_email: string | null;
}

/** A row of the activity log describing money that was given up. */
export interface CorteAdjustment {
  action: string;
  detail: string | null;
}

/** One person's drawer. */
export interface CorteLine extends Till {
  actor: string;
}

export interface Corte {
  /** Taken in another currency than the one counted here; listed, never added. */
  otherCurrencies?: OtherCurrencyTaking[];
  /** Busiest first — the drawer most worth counting carefully. */
  people: CorteLine[];
  /** Everything collected by a person, by everyone. The drawers, summed. */
  totals: Till;
  /**
   * Card money a diner paid online, which belongs to no drawer and so is shown
   * apart from the total anybody counts. The activity log never knew about it:
   * nobody was standing there to record it, so a night's real takings were
   * invisible to the one document that closes the night.
   */
  online: number;
  /**
   * Paid from a diner's own phone with their prepaid balance. A sale, in no
   * drawer and on no card: that money came in when the balance was loaded.
   */
  onlineSaldo: number;
  /** Served and never charged for. Not revenue, and not in the drawer. */
  writtenOff: number;
  /** Taken off bills as promotions. Also money that did not arrive. */
  discounted: number;
  /**
   * Handed back after it arrived: a cancelled sale's money, returned in cash at
   * the till, refunded to a card or put back on a prepaid balance. Unlike the two above it WAS in somebody's
   * drawer, so it is also taken out of that person's line — shown here as well
   * so a drawer that reads lower than its payments reads lower for a reason.
   */
  refunded: number;
  /**
   * Put on customer accounts in the period: food that went out and is owed,
   * not paid. Never in a drawer — a cashier who counted it in would be short.
   */
  onAccount: number;
  /**
   * What customers owe across all open accounts, whenever it was charged. The
   * corte closes the night; it does not close anybody's account, and this is
   * the number that says so.
   */
  accountsOwed: number;
  /** Activity without currency evidence, excluded from every money total. */
  unverifiedAdjustments: number;
}

/** Returns and waived bills are activity even when nobody collected today. */
export function hasCorteActivity(corte: Corte): boolean {
  return corte.people.length > 0 || Object.values(corte.totals).some(v => v !== 0)
    || [corte.online, corte.onlineSaldo, corte.writtenOff, corte.discounted, corte.refunded, corte.onAccount,
      corte.accountsOwed, corte.unverifiedAdjustments].some(v => v !== 0);
}

export function corteFrom(
  payments: CortePayment[],
  adjustments: CorteAdjustment[] = [],
): Corte {
  const byActor = new Map<string, PaymentLine[]>();
  let online = 0;
  let onlineSaldo = 0;

  for (const payment of payments) {
    // Nobody was holding a till, so this is not anybody's drawer to count.
    if (!payment.actor_email) {
      const amount = Number(payment.amount);
      if (!Number.isFinite(amount)) continue;
      if (payment.method === "saldo") onlineSaldo += amount;
      else online += amount;
      continue;
    }
    const lines = byActor.get(payment.actor_email) ?? [];
    lines.push({ amount: payment.amount, method: payment.method });
    byActor.set(payment.actor_email, lines);
  }

  let writtenOff = 0;
  let discounted = 0;
  let refunded = 0;
  let onAccount = 0;
  // Money handed back, by the drawer it leaves and the column it leaves from.
  // Keyed by the person who TOOK it, not the manager who pressed cancel: the
  // cash comes out of the till that took it in. A prepaid balance's share comes
  // off their saldo column, never off their cash.
  const handedBack = new Map<string, { cash: number; card: number; saldo: number }>();

  for (const row of adjustments) {
    const fields = parseLogDetail(row.detail);
    const amount = Number(fields?.amount);
    if (!Number.isFinite(amount)) continue;
    if (row.action === "written_off") writtenOff += amount;
    else if (row.action === "discounted") discounted += amount;
    else if (row.action === "charged") onAccount += amount;
    else if (row.action === "refunded") {
      // Without a method there is no telling which column it left, and a
      // corte that guesses is a corte nobody can sign. Card cancels logged
      // before this carried no amount at all, and are skipped above.
      const method = fields?.method;
      if (method !== "cash" && method !== "card" && method !== "saldo") continue;
      refunded += amount;
      const collector = fields?.collector;
      if (collector) {
        const back = handedBack.get(collector) ?? { cash: 0, card: 0, saldo: 0 };
        back[method] += amount;
        handedBack.set(collector, back);
      } else if (method === "card") {
        // Paid online by the diner, so it came out of nobody's drawer.
        online -= amount;
      } else if (method === "saldo") {
        // Paid from the diner's own balance, and back on it.
        onlineSaldo -= amount;
      }
    }
  }

  // Everybody who took money today, and everybody who handed some back — which
  // can be somebody who took nothing today: a sale rung up last night and
  // cancelled this morning leaves THIS morning's drawer.
  const actors = new Set([...byActor.keys(), ...handedBack.keys()]);
  const people = [...actors]
    .map(actor => {
      const till = tillFrom(byActor.get(actor) ?? []);
      const back = handedBack.get(actor) ?? { cash: 0, card: 0, saldo: 0 };
      return {
        actor,
        count: till.count,
        cash: round2(till.cash - back.cash),
        card: round2(till.card - back.card),
        saldo: round2(till.saldo - back.saldo),
        total: round2(till.total - back.cash - back.card - back.saldo),
      };
    })
    .sort((a, b) => b.total - a.total);

  // The drawers, summed — so the total and the lines above it cannot disagree.
  const totals = people.reduce(
    (sum, p) => ({
      count: sum.count + p.count,
      cash: round2(sum.cash + p.cash),
      card: round2(sum.card + p.card),
      saldo: round2(sum.saldo + p.saldo),
      total: round2(sum.total + p.total),
    }),
    { ...EMPTY_TILL },
  );

  return {
    people,
    totals,
    online: round2(online),
    onlineSaldo: round2(onlineSaldo),
    writtenOff: round2(writtenOff),
    discounted: round2(discounted),
    refunded: round2(refunded),
    onAccount: round2(onAccount),
    // Not the period's: the page reads the open balances and sets it.
    accountsOwed: 0,
    unverifiedAdjustments: 0,
  };
}
