import "server-only";
import { can } from "@/lib/plan";
import type { PlanLimits } from "@/lib/plan";
import { createAdminClient } from "@/lib/supabase/admin";

/** Server-only display decision. Account data and its count never leave this read. */
export async function staffCanOfferSaldo(restaurantId: string, currency: string, limits: PlanLimits | null): Promise<boolean> {
  if (currency !== "MXN") return false;
  const db = createAdminClient();
  const [settings, accounts] = await Promise.all([
    db.from("saldo_settings").select("enabled").eq("restaurant_id", restaurantId).maybeSingle(),
    db.from("saldo_accounts").select("id", { count: "exact", head: true }).eq("restaurant_id", restaurantId),
  ]);
  if (settings.error || accounts.error) return false;
  return Boolean(accounts.count) || (Boolean(limits && can(limits, "saldo")) && settings.data?.enabled === true);
}
