import { newToken, tokenHash } from "@/lib/digest-recipients";
import { everyRow } from "@/lib/paged";
import type { createAdminClient } from "@/lib/supabase/admin";
import { confirmationCutoff, type StockEmailRecipient } from "./recipient-status";

type Db = ReturnType<typeof createAdminClient>;
export const MAX_STOCK_EMAIL_RECIPIENTS = 10;
const STOPPED = { status: "stopped", confirm_token_hash: null, member_user_id: null };

export async function listStockRecipients(db: Db, restaurantId: string): Promise<StockEmailRecipient[]> {
  return everyRow<StockEmailRecipient>((from, to) => db.from("stock_email_recipients")
    .select("id, email, status, created_at, confirm_sent_at").eq("restaurant_id", restaurantId)
    .order("created_at").order("id").range(from, to).returns<StockEmailRecipient[]>(), "inventory email recipients");
}

export async function addStockRecipient(
  db: Db, actor: { restaurantId: string; email: string; userId: string }, email: string,
) {
  const token = newToken();
  const { data: outcome, error } = await db.rpc("add_stock_email_recipient_v2", {
    p_restaurant: actor.restaurantId, p_email: email, p_confirm_hash: tokenHash(token),
    p_stop_token: newToken(), p_actor: actor.email, p_actor_user: actor.userId,
  });
  if (error) throw new Error("Could not add an inventory email recipient", { cause: error });
  return { outcome, token };
}

export async function removeStockRecipient(db: Db, restaurantId: string, id: string): Promise<boolean> {
  const { data, error } = await db.from("stock_email_recipients").update(STOPPED)
    .eq("restaurant_id", restaurantId).eq("id", id).select("id").maybeSingle();
  if (error) throw new Error("Could not remove an inventory email recipient", { cause: error });
  return Boolean(data);
}

export async function expireStockInvitation(db: Db, restaurantId: string, token: string): Promise<void> {
  const { error } = await db.from("stock_email_recipients")
    .update({ confirm_token_hash: null, confirm_sent_at: confirmationCutoff(Date.now() - 1000) })
    .eq("restaurant_id", restaurantId).eq("status", "pending").eq("confirm_token_hash", tokenHash(token));
  if (error) throw new Error("Could not expire the unsent inventory email invitation", { cause: error });
}

export async function applyStockEmailLink(db: Db, kind: "confirm" | "stop", token: string): Promise<string | null> {
  const column = kind === "confirm" ? "confirm_token_hash" : "stop_token";
  const key = kind === "confirm" ? tokenHash(token) : token;
  // The unique capability identifies the tenant. Scope the mutation to that tenant and recheck the capability.
  const { data: recipient, error: lookupError } = await db.from("stock_email_recipients")
    .select("id, restaurant_id").eq(column, key).maybeSingle();
  if (lookupError) throw new Error("Could not resolve an inventory email link", { cause: lookupError });
  if (!recipient) return null;

  const { data: restaurant, error: restaurantError } = await db.from("restaurants").select("name")
    .eq("id", recipient.restaurant_id).maybeSingle();
  if (restaurantError) throw new Error("Could not read the inventory email restaurant", { cause: restaurantError });
  if (!restaurant) return null;

  const table = db.from("stock_email_recipients");
  const now = new Date();
  const mutation = table.update(kind === "stop"
    ? STOPPED
    : { status: "confirmed", confirm_token_hash: null, confirmed_at: now.toISOString(), member_user_id: null });
  const scoped = mutation.eq("id", recipient.id).eq("restaurant_id", recipient.restaurant_id).eq(column, key);
  const change = kind === "stop" ? scoped : scoped.eq("status", "pending").gte("confirm_sent_at", confirmationCutoff(now.getTime()));
  const { data, error } = await change.select("id").maybeSingle();
  if (error) throw new Error("Could not apply an inventory email link", { cause: error });
  return data ? restaurant.name as string : null;
}
