import { everyRow } from "@/lib/paged";
import { feesKeptSince } from "@/lib/report-fees";
import type { createAdminClient } from "@/lib/supabase/admin";
import { feeRate, type FeePayment, type FeeRate } from "./fees";
import { withProcessingFees } from "./processing-fees";
import { readTerminalFees } from "./terminal-fees";

interface CostsFeeSettings {
  currency: string;
  terminal_fee_pct: number;
  timezone: string | null;
}

export async function readCostsFees(
  db: ReturnType<typeof createAdminClient>, restaurantId: string, restaurant: CostsFeeSettings, since: string, until: string,
): Promise<{ fees: FeeRate; unverifiedFees: number }> {
  const { currency, timezone } = restaurant;
  const terminalFeePct = Number(restaurant.terminal_fee_pct);
  const payments = await everyRow<FeePayment>((a, b) => db.from("payments")
    .select("amount, method, currency, stripe_payment_intent, stripe_account_id")
    .eq("restaurant_id", restaurantId).eq("currency", currency).gte("created_at", since).order("id").range(a, b),
    "the period's payments");
  // What we kept, from the same ledger the month's ceiling reads.
  const platformFees = await feesKeptSince(restaurantId, since, currency);
  const terminalFees = await readTerminalFees(db, restaurantId, currency, since, until,
    timezone ?? "America/Mexico_City", terminalFeePct);
  return {
    fees: feeRate(await withProcessingFees(payments), platformFees.kept, terminalFeePct, terminalFees),
    unverifiedFees: platformFees.unverified,
  };
}
