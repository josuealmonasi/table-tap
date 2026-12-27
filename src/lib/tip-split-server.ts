// SERVER-ONLY. Tip splits, read with the secret key: no browser role can read
// `tip_splits`, and every caller has already checked who is asking.
import { createAdminClient } from "@/lib/supabase/admin";
import { everyRow } from "@/lib/paged";
import { TIP_SPLIT_DAYS, type MyTip, type TipBasis, type TipPerson, type TipShift } from "@/lib/tip-split";

interface ShiftRow {
  shift_id: string;
  opened_at: string;
  closed_at: string;
  pool: { currency: string; cash_cents: number; card_cents: number; before_cents: number; pool_cents: number };
  split: {
    id: string; basis: TipBasis; pool_cents: number; created_by: string; created_at: string;
    shares: { user_id: string | null; name: string; units: number; amount_cents: number }[];
  } | null;
}

/** The last two weeks' closed shifts with tips, newest first. */
export async function readTipShifts(restaurantId: string, now: Date): Promise<TipShift[]> {
  const since = new Date(now.getTime() - TIP_SPLIT_DAYS * 86_400_000).toISOString();
  const { data, error } = await createAdminClient().rpc("tip_shifts_v1", { p_restaurant: restaurantId, p_since: since });
  if (error) throw new Error(`the shifts' tips: ${error.message}`);
  return ((data ?? []) as ShiftRow[]).map(row => ({
    id: row.shift_id,
    openedAt: row.opened_at,
    closedAt: row.closed_at,
    pool: {
      currency: row.pool.currency, cashCents: Number(row.pool.cash_cents), cardCents: Number(row.pool.card_cents),
      beforeCents: Number(row.pool.before_cents), poolCents: Number(row.pool.pool_cents),
    },
    split: row.split && {
      id: row.split.id, basis: row.split.basis, poolCents: Number(row.split.pool_cents),
      createdBy: row.split.created_by, createdAt: row.split.created_at,
      shares: row.split.shares.map(s => ({ userId: s.user_id, name: s.name, units: Number(s.units), amountCents: Number(s.amount_cents) })),
    },
  }));
}

/** The team members who can share in tips: everyone but owners and the accountant. */
export async function readTipPeople(restaurantId: string): Promise<TipPerson[]> {
  const db = createAdminClient();
  const team = await everyRow<{ user_id: string; email: string; role: string }>((a, b) => db.from("staff")
    .select("user_id, email, role").eq("restaurant_id", restaurantId)
    .in("role", ["manager", "waiter", "cashier", "kitchen", "support"]).order("id").range(a, b), "the team");
  if (team.length === 0) return [];
  const { data, error } = await db.from("profiles").select("user_id, full_name").in("user_id", team.map(m => m.user_id));
  if (error) throw new Error(`the team's names: ${error.message}`);
  const names = new Map((data ?? []).map(p => [p.user_id as string, String(p.full_name ?? "").trim()]));
  return team
    .map(m => ({ userId: m.user_id, name: names.get(m.user_id) || m.email, role: m.role }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** One person's own part of each shift, newest first. Never anybody else's. */
export async function readMyTips(restaurantId: string, userId: string): Promise<MyTip[]> {
  const { data, error } = await createAdminClient().from("tip_split_shares")
    .select("amount_cents, tip_splits!inner(id, currency, restaurant_id, replaced_at, cash_shifts!inner(closed_at))")
    .eq("user_id", userId).eq("tip_splits.restaurant_id", restaurantId).is("tip_splits.replaced_at", null)
    .order("created_at", { referencedTable: "tip_splits", ascending: false }).limit(200);
  if (error) throw new Error(`your tips: ${error.message}`);
  type Row = { amount_cents: number; tip_splits: { id: string; currency: string; cash_shifts: { closed_at: string } } };
  return ((data ?? []) as unknown as Row[])
    .map(r => ({ id: r.tip_splits.id, closedAt: r.tip_splits.cash_shifts.closed_at, currency: r.tip_splits.currency, amountCents: Number(r.amount_cents) }))
    .sort((a, b) => b.closedAt.localeCompare(a.closedAt))
    .slice(0, 30);
}
