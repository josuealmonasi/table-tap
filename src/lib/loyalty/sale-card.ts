import { apiError } from "@/lib/api-error";
import { getPlan } from "@/lib/plan-server";
import { loyaltyOn } from "./server";
import { normalizeCode } from "./code";
import { createAdminClient } from "@/lib/supabase/admin";
import { saleAttachmentId } from "./credential";
import { cardForSale } from "./attachment-server";

/** The transaction gets a server-resolved card id, never a caller's row id. */
export async function saleCard(restaurantId: string, raw: unknown, collected = false, attachment?: unknown, queuedCardId?: string) {
  if (raw == null && attachment == null && !queuedCardId) return { cardId: null };
  const code = typeof raw === "string" ? normalizeCode(raw) : null;
  const id = queuedCardId ?? saleAttachmentId(restaurantId, attachment);
  if (!code && !id) return collected ? { cardId: null } : { error: await apiError("rewards.invalid", 400) };
  // Collected money still settles if the card was deleted or the program switched off.
  if (collected) return { cardId: await resolveSaleCard(restaurantId, code, id) };
  const plan = await getPlan(restaurantId);
  if (!(await loyaltyOn(restaurantId, plan?.limits ?? null))) return { error: await apiError("loyaltyAttach.off", 409) };
  const cardId = await resolveSaleCard(restaurantId, code, id);
  return cardId ? { cardId } : { error: await apiError("loyaltyAttach.unknown", 404) };
}

async function resolveSaleCard(restaurantId: string, code: string | null, id: string | null): Promise<string | null> {
  if (!id) return code ? cardForSale(restaurantId, code) : null;
  const { data, error } = await createAdminClient().from("loyalty_cards").select("id")
    .eq("restaurant_id", restaurantId).eq("id", id).maybeSingle();
  if (error) throw new Error("Could not resolve loyalty attachment");
  return data?.id ?? null;
}
