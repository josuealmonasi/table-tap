import type { SupabaseClient } from "@supabase/supabase-js";
import { everyRowIn } from "@/lib/paged";

/**
 * The currency a ceiling is measured in, by the rule account_charge_v3 and
 * account_limit_unapproved_v1 apply: the approved `credit_currency`; for a
 * ceiling from before that column, the currency of the account's latest
 * charge that was not written off; and with neither, no currency at all: the
 * database refuses every charge until a manager sets the limit again.
 *
 * Returns, for each legacy account (null credit_currency), its latest charge's
 * currency. An account missing from the map has no such charge.
 */
export async function legacyLimitCurrencies(
  db: SupabaseClient, restaurantId: string, accountIds: string[],
): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  if (!accountIds.length) return found;
  const rows = await everyRowIn<{ account_id: string; currency: string; created_at: string }>(accountIds,
    (ids, a, b) => db.from("orders").select("account_id, currency, created_at")
      .eq("restaurant_id", restaurantId).in("account_id", ids).eq("written_off", false)
      .order("created_at", { ascending: false }).order("id").range(a, b), "the accounts' last charges");
  for (const row of rows) {
    const known = found.get(row.account_id);
    if (!known) found.set(row.account_id, row.currency);
  }
  return found;
}

/** The ceiling's currency, or null when the database would refuse every charge. */
export function limitCurrencyOf(creditCurrency: string | null, legacy: Map<string, string>, accountId: string): string | null {
  return creditCurrency ?? legacy.get(accountId) ?? null;
}
