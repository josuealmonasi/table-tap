import { vi } from "vitest";
import type { RecoveryContext } from "../job";

export const day = "2026-12-04";
const plan = { allows_inventory: true, allows_costs: false };
type User = { email: string; email_confirmed_at: string | null };
export const args = { p_restaurant: "r1", p_day: day };
export const first = { id: "p1", email: "First@example.test", stop_token: "first", member_user_id: null as string | null, status: "confirmed" };
export const second = { ...first, id: "p2", email: "second@example.test", stop_token: "second" };
export const claim = vi.fn();
export const finish = vi.fn();
export const record = vi.fn();

export function fixture(scope: "low" | "all" = "all") {
  const restaurant = {
    id: "r1", name: "Bistro", owner_id: null as string | null, timezone: "America/Mexico_City",
    low_stock_threshold: 5, plan_status: "active", suspended_at: null as string | null, plan_limits: { ...plan },
    stock_email: { enabled: true, hour: 23, scope, days: [5], products: true, ingredients: true },
    stock_email_sends: [] as { send_day: string; status: string; attempts: number; claimed_at: string }[],
  };
  const recipients = [{ ...first }, { ...second }];
  const accepted = new Set<string>();
  const staffIds = new Set<string>();
  const users = new Map<string, User>();
  const readRestaurant = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
  const getUserById = vi.fn(async (id: string): Promise<{ data: { user: User | null }; error?: { status: number } }> =>
    ({ data: { user: users.get(id) ?? null } }));
  const db = {
    rpc: claim,
    auth: { admin: { getUserById } },
    from: (table: string) => {
      const filters = new Map<string, unknown>();
      let delivery: { restaurant_id: string; send_day: string; email_key: string } | undefined;
      let offset = 0;
      const lookup = () => {
        switch (table) {
          case "restaurants": {
            const userId = String(filters.get("staff.user_id"));
            return { ...restaurant, staff: staffIds.has(userId) ? [{ user_id: userId }] : [] };
          }
          case "stock_email_recipients":
            return recipients.find(r => r.id === filters.get("id") && r.status === filters.get("status"));
          case "stock_email_deliveries":
            return accepted.has(`${delivery?.restaurant_id}/${delivery?.send_day}/${delivery?.email_key}`) ? delivery : null;
          case "stock_email_sends": {
            const previous = restaurant.stock_email_sends.find(row => row.send_day === filters.get("send_day"));
            return { send_day: filters.get("send_day"), claimed_at: new Date().toISOString(), attempts: (previous?.attempts ?? 0) + 1 };
          }
        }
      };
      const query = {
        select: () => query, order: () => query, contains: () => query, gte: () => query, lte: () => query,
        update: (value: unknown) => { finish(value, filters); return query; },
        eq: (column: string, value: unknown) => { filters.set(column, value); return query; },
        match: (value: typeof delivery) => { delivery = value; return query; },
        range: (from: number) => { offset = from; return query; },
        returns: async () => ({ data: table === "restaurants" ? (offset === 0 ? [restaurant] : [])
          : recipients.filter(r => r.status === filters.get("status")).map(r => ({ ...r })) }),
        single: async () => ({ data: lookup() }),
        maybeSingle: async () => {
          const data = lookup();
          if (table === "restaurants") await readRestaurant();
          return { data };
        },
        upsert: async (value: NonNullable<typeof delivery>) => {
          record(value);
          accepted.add(`${value.restaurant_id}/${value.send_day}/${value.email_key}`);
          return {};
        },
      };
      return query;
    },
  };
  const context = { db, deadline: Date.now() + 10_000 } as unknown as RecoveryContext;
  return { context, restaurant, recipients, staffIds, users, readRestaurant, getUserById };
}
