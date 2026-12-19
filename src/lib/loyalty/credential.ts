import { createHmac, timingSafeEqual } from "node:crypto";
import { createAdminClient } from "@/lib/supabase/admin";
import { loyaltyCredentialKey } from "./credential-key";

function digest(value: string): string {
  return createHmac("sha256", loyaltyCredentialKey()).update(value).digest("hex");
}

export const codeDigest = (code: string): string => digest(`loyalty-code|${code}`);
export const cardLabel = (id: string): string => id.replaceAll("-", "").slice(0, 8).toUpperCase();

export async function cardIdForCode(code: string, restaurantId?: string): Promise<string | null> {
  let query = createAdminClient().from("loyalty_cards").select("id").eq("credential_digest", codeDigest(code));
  if (restaurantId) query = query.eq("restaurant_id", restaurantId);
  const { data, error } = await query.maybeSingle();
  if (error) throw new Error("Could not resolve loyalty card");
  return data?.id ?? null;
}

export function saleAttachment(restaurantId: string, cardId: string): string {
  return `${cardId}.${digest(`loyalty-sale|${restaurantId}|${cardId}`)}`;
}

export function saleAttachmentId(restaurantId: string, value: unknown): string | null {
  if (typeof value !== "string" || !/^[0-9a-f-]{36}\.[a-f0-9]{64}$/.test(value)) return null;
  const id = value.slice(0, 36);
  return timingSafeEqual(Buffer.from(value), Buffer.from(saleAttachment(restaurantId, id))) ? id : null;
}
