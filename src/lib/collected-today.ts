import { createAdminClient } from "@/lib/supabase/admin";
import { readCortePayments } from "@/lib/analytics-read";
import { corteFrom } from "@/lib/corte";
import { readCorteAdjustments } from "@/lib/corte-adjustments";

/**
 * What the restaurant has collected since `dayStart`, net of what it handed
 * back: the figure the corte signs for (every drawer plus online card money),
 * and sales paid with saldo. Loading a balance is not a sale and is not here.
 *
 * The orders board used to add up today's PAID ORDERS instead. A MX$50
 * collection on a MX$100 order, a paid split share, and yesterday's account
 * order settled today all arrive as payments without a paid order created
 * today, so the board read MX$0 for money in the drawer (audit N, finding 4).
 * Read from the same ledger and the same returns as the corte, the two
 * screens cannot disagree.
 */
export async function collectedToday(restaurantId: string, currency: string, dayStart: Date): Promise<number> {
  const admin = createAdminClient();
  const since = dayStart.toISOString();
  const [paid, adjustments] = await Promise.all([
    readCortePayments(admin, restaurantId, currency, since),
    readCorteAdjustments(admin, restaurantId, currency, since),
  ]);
  const corte = corteFrom(paid, adjustments.verified);
  return Math.round((corte.totals.total + corte.online + corte.onlineSaldo) * 100) / 100;
}
