// SERVER-ONLY. What Support reads but never changes (backlog 114): the latest
// orders, payments and refunds, the chargebacks, and its own activity.
//
// Read with the admin client, scoped by restaurant here, rather than by
// widening RLS: the policies on these tables stay as they are, and Support
// gets a fixed window of the newest rows, not a query it can shape.
import { createAdminClient } from "@/lib/supabase/admin";
import { readDisputes } from "@/lib/disputes/read";
import type { UserLog } from "@/hooks/useUserLogs";

/** The newest rows of each list: ten reads as a list, as the activity log pages. A history to scan, not an export. */
export const SUPPORT_RECORDS = 10;

export interface SupportOrder { id: string; created_at: string; table_label: string | null; status: string;
  total: number; currency: string; paid: boolean; written_off: boolean }
export interface SupportPayment { id: string; created_at: string; order_id: string | null; amount: number; currency: string | null; method: "card" | "cash" | "saldo" }
export interface SupportRefund { id: string; created_at: string; source: string; amount: number; currency: string; status: string }
export interface SupportDispute { id: string; provider_created_at: string; order_id: string | null; amount_minor: number;
  currency: string; status: string }

export interface SupportRecords {
  orders: SupportOrder[];
  payments: SupportPayment[];
  refunds: SupportRefund[];
  disputes: SupportDispute[];
  /** Support's own actions only: the log also carries hires and role changes, which are the owner's. */
  activity: UserLog[];
}

export async function readSupportRecords(restaurantId: string, email: string, userId: string | null): Promise<SupportRecords> {
  const db = createAdminClient();
  // "Your history" starts when this login joined: a mailbox reissued to a new
  // person (a removed co-owner's, say) must not show the last one's activity
  // (sweep-support 15). The staff row is per login, so a new login starts clean.
  const { data: seat, error: seatError } = userId
    ? await db.from("staff").select("created_at").eq("restaurant_id", restaurantId).eq("user_id", userId).maybeSingle()
    : { data: null, error: null };
  if (seatError) throw new Error("Could not read the activity");
  const since = seat?.created_at ?? null;
  const newest = <T>(q: PromiseLike<{ data: T[] | null; error: unknown }>, what: string): Promise<T[]> =>
    Promise.resolve(q).then(({ data, error }) => {
      if (error) throw new Error(`Could not read ${what}`);
      return data ?? [];
    });
  const [orders, payments, refunds, disputes, activity] = await Promise.all([
    newest<SupportOrder>(db.from("orders").select("id, created_at, table_label, status, total, currency, paid, written_off")
      .eq("restaurant_id", restaurantId).order("created_at", { ascending: false }).limit(SUPPORT_RECORDS), "the orders"),
    newest<SupportPayment>(db.from("payments").select("id, created_at, order_id, amount, currency, method")
      .eq("restaurant_id", restaurantId).order("created_at", { ascending: false }).limit(SUPPORT_RECORDS), "the payments"),
    newest<SupportRefund>(db.from("refund_operations").select("id, created_at, source, amount, currency, status")
      .eq("restaurant_id", restaurantId).order("created_at", { ascending: false }).limit(SUPPORT_RECORDS), "the refunds"),
    readDisputes(db, restaurantId).then(({ cases }) => cases
      .map(c => ({ id: c.id, provider_created_at: c.provider_created_at, order_id: c.order_id, amount_minor: Number(c.amount_minor),
        currency: c.currency, status: c.status }))
      .sort((a, b) => b.provider_created_at.localeCompare(a.provider_created_at)).slice(0, SUPPORT_RECORDS)),
    newest<UserLog>(db.from("user_logs").select("id, actor_email, entity, action, detail, target_role, target_email, created_at")
      .eq("restaurant_id", restaurantId).eq("actor_email", email).gte("created_at", since ?? "1970-01-01T00:00:00Z")
      .order("created_at", { ascending: false }).limit(SUPPORT_RECORDS), "the activity"),
  ]);
  return {
    orders: orders.map(o => ({ ...o, total: Number(o.total) })),
    payments: payments.map(p => ({ ...p, amount: Number(p.amount) })),
    refunds: refunds.map(r => ({ ...r, amount: Number(r.amount) })),
    disputes, activity,
  };
}
