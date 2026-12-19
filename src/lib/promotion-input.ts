import type { PromotionKind } from "@/lib/promotions";

/** Limits for tiered price breaks used by both the editor and the API. */
export const MAX_TIER_QTY = 1_000;
export const MAX_TIERS = 20;

export interface Body {
  kind?: PromotionKind;
  name?: string;
  emoji?: string;
  description?: string | null;
  comboPrice?: number | null;
  buyQty?: number | null;
  payQty?: number | null;
  tiers?: { qty: number; price: number }[] | null;
  items?: { itemId: string; qty: number }[];
}

