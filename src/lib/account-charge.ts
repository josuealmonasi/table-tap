import type { NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { createAdminClient } from "@/lib/supabase/admin";
import { checkoutPageRpc } from "@/lib/checkout-page-rpc";
import { formatMoney } from "@/lib/format";

/** What `account_charge()` answered. */
export type ChargeResult =
  | { outcome: "charged"; amount: number; owed: number }
  | { outcome: "limit"; owed: number; limit: number; currency?: string }
  | { outcome: "limit_currency"; limit: number; limitCurrency: string; currency: string }
  | { outcome: "closed" | "stale" | "partly_paid" | "paying" | "mixed_currency" | "limit_unapproved" | "pickup" };

/**
 * Puts orders on an account, under the account's lock in the database. Shared
 * by the bill's "put it on the account" and by a sale rung at the till, so
 * the ceiling and the refusals are the same wherever the food goes out.
 */
export async function chargeAccount(
  restaurantId: string,
  accountId: string,
  orderIds: string[],
  expected: number,
  actor: string,
): Promise<ChargeResult> {
  const { data, error } = await checkoutPageRpc("account_charge_v3", {
    p_restaurant: restaurantId,
    p_account: accountId,
    p_orders: orderIds,
    p_expected: expected,
    p_actor: actor,
  });
  if (error) throw new Error(`Could not charge the account: ${error.message}`);
  const r = data as { outcome: string; amount?: number; owed?: number; limit?: number; currency?: string; limit_currency?: string };
  if (r.outcome === "charged") return { outcome: "charged", amount: Number(r.amount), owed: Number(r.owed) };
  if (r.outcome === "limit") return { outcome: "limit", owed: Number(r.owed), limit: Number(r.limit), currency: r.currency };
  if (r.outcome === "limit_currency") {
    return { outcome: "limit_currency", limit: Number(r.limit), limitCurrency: String(r.limit_currency), currency: String(r.currency) };
  }
  return { outcome: r.outcome as "closed" | "stale" | "partly_paid" | "paying" | "mixed_currency" | "limit_unapproved" | "pickup" };
}

/** The sentence for a charge the database turned down — each one says what to do. */
export async function chargeRefusal(
  result: Exclude<ChargeResult, { outcome: "charged" }>,
  currency: string,
): Promise<NextResponse> {
  switch (result.outcome) {
    case "mixed_currency":
      return await apiError("apiErr.accountCurrency", 409);
    case "limit":
      return await apiError("apiErr.accountOverLimit", 409, {
        owed: formatMoney(result.owed, result.currency ?? currency),
        limit: formatMoney(result.limit, result.currency ?? currency),
      });
    case "limit_currency":
      // A ceiling has no exchange rate: a manager approves one in the new currency (sweep 8, finding 2).
      return await apiError("apiErr.accountLimitCurrency", 409, {
        // The till hands over the database's own answer, spelled `limit_currency`.
        limit: formatMoney(Number(result.limit), result.limitCurrency ?? (result as { limit_currency?: string }).limit_currency ?? currency),
        currency: result.currency ?? currency,
      });
    case "limit_unapproved":
      // A legacy ceiling no one approved in any currency (backlog 35, finding 2).
      return await apiError("apiErr.accountLimitUnapproved", 409);
    case "closed":
      return await apiError("apiErr.accountClosed", 409);
    case "partly_paid":
      return await apiError("apiErr.accountPartlyPaid", 409);
    case "paying":
      return await apiError("apiErr.accountBillPaying", 409);
    case "pickup":
      // A pickup is prepaid online (account_charge_v2 says so by name).
      return await apiError("apiErr.pickupNotOwed", 409);
    default:
      return await apiError("apiErr.accountBillChanged", 409);
  }
}

/** The restaurant's currency, for the amounts a refusal names. */
export async function currencyOf(restaurantId: string): Promise<string> {
  const { data } = await createAdminClient().from("restaurants").select("currency").eq("id", restaurantId).maybeSingle();
  return (data?.currency as string | undefined) ?? "MXN";
}
