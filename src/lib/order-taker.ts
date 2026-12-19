// SERVER-ONLY. Who took an order, for the ticket's "Mesero" / "Cajero" line
// (owner, 2026-12-08). Written once when a waiter or the till rings an order;
// read when a ticket is printed. The address is stored, the profile name is
// printed: a ticket shows a person, never their login.
import type { createAdminClient } from "@/lib/supabase/admin";

type Db = ReturnType<typeof createAdminClient>;

/** Records the taker. A failure is logged and swallowed: the order already exists, and the line is a courtesy. */
export async function recordOrderTaker(db: Db, restaurantId: string, orderId: string, email: string): Promise<void> {
  try {
    const { error } = await db.from("order_takers").upsert(
      { order_id: orderId, restaurant_id: restaurantId, taker_email: email },
      { onConflict: "order_id", ignoreDuplicates: true },
    );
    if (error) console.error("order taker not recorded", orderId, error.message);
  } catch (error) {
    console.error("order taker not recorded", orderId, error);
  }
}

export interface TicketTaker {
  /** A table's round is the waiter's; a counter sale is the cashier's. */
  kind: "waiter" | "cashier";
  name: string;
}

/**
 * The name to print: the profile name of whoever took the first of these
 * orders that has one. Nothing when nobody is recorded or the login has no
 * name — a ticket never prints an email address.
 */
export async function ticketTaker(db: Db, restaurantId: string, orders: { id: string; table_label?: string | null }[]): Promise<TicketTaker | null> {
  if (orders.length === 0) return null;
  const { data: takers, error } = await db.from("order_takers").select("order_id, taker_email")
    .eq("restaurant_id", restaurantId).in("order_id", orders.map(o => o.id));
  if (error || !takers?.length) return null;
  const byOrder = new Map(takers.map(t => [t.order_id as string, t.taker_email as string]));
  const order = orders.find(o => byOrder.has(o.id));
  if (!order) return null;
  const email = byOrder.get(order.id)!;
  const [{ data: seat }, { data: restaurant }] = await Promise.all([
    db.from("staff").select("user_id").eq("restaurant_id", restaurantId).eq("email", email).maybeSingle(),
    db.from("restaurants").select("owner_id").eq("id", restaurantId).maybeSingle(),
  ]);
  let userId = (seat?.user_id as string | undefined) ?? null;
  if (!userId && restaurant?.owner_id) {
    // The owner has no staff row: theirs is the restaurant's own login.
    const { data: owner } = await db.auth.admin.getUserById(restaurant.owner_id as string);
    if (owner?.user?.email === email) userId = owner.user.id;
  }
  if (!userId) return null;
  const { data: profile } = await db.from("profiles").select("full_name").eq("user_id", userId).maybeSingle();
  const name = String(profile?.full_name ?? "").trim();
  return name ? { kind: order.table_label ? "waiter" : "cashier", name } : null;
}
