import { CONFIRM_DAYS, newToken, tokenHash, type DigestRecipient } from "@/lib/digest-recipients";
import type { createAdminClient } from "@/lib/supabase/admin";

type Db = ReturnType<typeof createAdminClient>;
export const MAX_STOCK_EMAIL_RECIPIENTS = 10;

export async function listStockRecipients(db: Db, restaurantId: string): Promise<DigestRecipient[]> {
  const { data, error } = await db.from("stock_email_recipients")
    .select("id, email, status, created_at").eq("restaurant_id", restaurantId)
    .order("created_at").order("id").returns<DigestRecipient[]>();
  if (error) throw new Error("Could not read inventory email recipients", { cause: error });
  return data ?? [];
}

export async function addStockRecipient(db: Db, restaurantId: string, email: string, actor: string) {
  const token = newToken();
  const { data: outcome, error } = await db.rpc("add_stock_email_recipient_v1", {
    p_restaurant: restaurantId, p_email: email, p_confirm_hash: tokenHash(token), p_stop_token: newToken(), p_actor: actor,
  });
  if (error) throw new Error("Could not add an inventory email recipient", { cause: error });
  return { outcome, token };
}

export async function removeStockRecipient(db: Db, restaurantId: string, id: string): Promise<boolean> {
  const { data, error } = await db.from("stock_email_recipients").delete()
    .eq("restaurant_id", restaurantId).eq("id", id).select("id").maybeSingle();
  if (error) throw new Error("Could not remove an inventory email recipient", { cause: error });
  return Boolean(data);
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
  const mutation = kind === "stop" ? table.delete() : table.update({
    status: "confirmed", confirm_token_hash: null, confirmed_at: now.toISOString(),
  });
  const scoped = mutation.eq("id", recipient.id).eq("restaurant_id", recipient.restaurant_id).eq(column, key);
  const since = new Date(now.getTime() - CONFIRM_DAYS * 86_400_000).toISOString();
  const change = kind === "stop" ? scoped : scoped.eq("status", "pending").gt("confirm_sent_at", since);
  const { data, error } = await change.select("id").maybeSingle();
  if (error) throw new Error("Could not apply an inventory email link", { cause: error });
  return data ? restaurant.name as string : null;
}
