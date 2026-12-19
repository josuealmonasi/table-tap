import { matchesDinerScope, type MatchDinerQuote } from "@/lib/diner-attempt";
import { dinerCurrency } from "@/lib/diner-currency";
import { round2 } from "@/lib/money";
import type { createAdminClient } from "@/lib/supabase/admin";
import { ordersTipBase, tipFromPercent } from "@/lib/tip-base";

interface AccountQuote {
  restaurantId: string;
  accountId: string;
  stripeAccount: string;
  currency?: string;
  expected: number;
  exactTip: number | null;
  tipPct: number;
}

interface StatementOrder {
  id: string;
  currency: string;
  total: number;
  tip: number;
  service_fee: number;
}

/** Compare the current statement with the checkout holding its original orders and tip. */
export function matchAccountCheckoutQuote(
  db: ReturnType<typeof createAdminClient>, quote: AccountQuote,
): MatchDinerQuote {
  return async attempt => {
    const checkoutId = attempt.stripe_params.metadata?.account_checkout;
    if (!checkoutId) return false;
    const [saved, statement] = await Promise.all([
      db.from("account_checkouts").select("amount, tip")
        .eq("restaurant_id", quote.restaurantId).eq("account_id", quote.accountId)
        .eq("id", checkoutId).eq("status", "open").maybeSingle(),
      db.rpc("account_statement_v1", { p_restaurant: quote.restaurantId, p_account: quote.accountId }),
    ]);
    if (saved.error || statement.error || !Array.isArray(statement.data?.orders)) {
      throw new Error("Could not verify the account checkout quote");
    }
    if (!saved.data) return false;
    const orders: StatementOrder[] = statement.data.orders.filter((o: StatementOrder) => !quote.currency || o.currency === quote.currency);
    const currency = dinerCurrency(orders);
    if (!currency) return false;
    const amount = Number(saved.data.amount);
    const owed = round2(orders.reduce((sum, o) => sum + Number(o.total), 0));
    const tip = Math.min(quote.exactTip ?? tipFromPercent(ordersTipBase(orders), quote.tipPct), amount);
    return owed === round2(amount) && owed === round2(quote.expected) && tip === Number(saved.data.tip)
      && matchesDinerScope(attempt, orders.map(o => o.id), currency, Math.round(round2(amount + tip) * 100), quote.stripeAccount);
  };
}
