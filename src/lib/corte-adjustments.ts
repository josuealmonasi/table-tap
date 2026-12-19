import type { CorteAdjustment } from "@/lib/corte";
import { corteLogs, type CorteLog } from "@/lib/corte-log";
import { everyRow } from "@/lib/paged";
import { returnAdjustment } from "@/lib/refunds/adjustments";
import { readReturnEvents } from "@/lib/refunds/events";
import type { createAdminClient } from "@/lib/supabase/admin";

/**
 * Everything `corteFrom` subtracts or sets aside for one window: bill
 * write-offs and logged refunds from the activity log, plus every completed
 * return from the canonical return events.
 *
 * The Analytics corte and the daily digest both read it here. The digest used
 * to pass payments alone, so MX$100 collected in cash with MX$30 handed back
 * from that drawer read MX$100 cash in the mail and MX$70 on the corte
 * (bl24, finding 4). One reader, so the two cannot drift apart again.
 */
export async function readCorteAdjustments(db: ReturnType<typeof createAdminClient>, restaurantId: string,
  currency: string, from: string, to?: string): Promise<{ verified: CorteAdjustment[]; unverified: number }> {
  const logs = await everyRow<CorteLog & { id: string }>((a, b) => {
    const query = db.from("user_logs").select("id, entity, action, detail")
      .eq("restaurant_id", restaurantId)
      .in("action", ["written_off", "refunded"])
      .gte("created_at", from)
      .order("id").range(a, b);
    return to ? query.lt("created_at", to) : query;
  }, "the period's write-offs and refunds");
  // An import keeps its original log time. Read events after the logs so an
  // import committed during the read also replaces its log. The verified
  // currency wins even if the old log was filed under another currency.
  const returns = await readReturnEvents(db, restaurantId, from, to);
  const imported = new Set(returns.map(r => r.historical_log_id));
  const log = corteLogs(logs.filter(r => !imported.has(r.id)), currency);
  return {
    verified: [...log.verified, ...returns.filter(r => r.currency === currency).map(returnAdjustment)],
    unverified: log.unverified,
  };
}
