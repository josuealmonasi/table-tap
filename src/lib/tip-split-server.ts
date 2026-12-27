// SERVER-ONLY. Tip splits, read with the secret key: no browser role can read
// `tip_splits`, and every caller has already checked who is asking.
import { createAdminClient } from "@/lib/supabase/admin";
import { everyRow } from "@/lib/paged";
import type { MyTip, TipBasis, TipGroup, TipPeriod, TipPerson } from "@/lib/tip-split";

interface GroupRow {
  shift_ids: string[];
  period: TipPeriod;
  current: boolean;
  opened_at: string;
  closed_at: string;
  pool: { currency: string; cash_cents: number; card_cents: number; before_cents: number; pool_cents: number };
  split: {
    id: string; basis: TipBasis; pool_cents: number; created_by: string; created_at: string;
    shares: { user_id: string | null; name: string; units: number; amount_cents: number }[];
  } | null;
}

/** What there is to share and what has been, newest first (`tip_groups_v1` says how far back). */
export async function readTipGroups(restaurantId: string, now: Date): Promise<TipGroup[]> {
  const { data, error } = await createAdminClient().rpc("tip_groups_v1", { p_restaurant: restaurantId, p_now: now.toISOString() });
  if (error) throw new Error(`the shifts' tips: ${error.message}`);
  return ((data ?? []) as GroupRow[]).map(row => ({
    id: row.shift_ids[0],
    shiftIds: row.shift_ids,
    period: row.period,
    current: row.current,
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

/** How this restaurant groups its shifts now. */
export async function readTipPeriod(restaurantId: string): Promise<TipPeriod> {
  const { data, error } = await createAdminClient().from("restaurants").select("tip_period").eq("id", restaurantId).single();
  if (error) throw new Error(`how tips are shared: ${error.message}`);
  return data.tip_period as TipPeriod;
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

/** One person's own part of each split, newest first. Never anybody else's. */
export async function readMyTips(restaurantId: string, userId: string): Promise<MyTip[]> {
  const { data, error } = await createAdminClient().from("tip_splits")
    .select("id, currency, period, opened_at, closed_at, tip_split_shares!inner(amount_cents)")
    .eq("restaurant_id", restaurantId).is("replaced_at", null).eq("tip_split_shares.user_id", userId)
    .order("closed_at", { ascending: false }).limit(30);
  if (error) throw new Error(`your tips: ${error.message}`);
  type Row = { id: string; currency: string; period: TipPeriod; opened_at: string; closed_at: string; tip_split_shares: { amount_cents: number }[] };
  return ((data ?? []) as Row[]).map(r => ({
    id: r.id, period: r.period, openedAt: r.opened_at, closedAt: r.closed_at, currency: r.currency,
    amountCents: r.tip_split_shares.reduce((sum, s) => sum + Number(s.amount_cents), 0),
  }));
}
