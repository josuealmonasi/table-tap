/** Ingredient id to quantity, in the ingredient's own unit. */
export type Usage = Map<string, number>;

export type WasteReason = "spoiled" | "unsold" | "mistake" | "staff" | "returned";
export const WASTE_REASONS: WasteReason[] = ["spoiled", "unsold", "mistake", "staff", "returned"];
/** A plate a customer sent back: a loss to report, but its food left with the sale. */
export const PRODUCT_ONLY_REASONS: WasteReason[] = ["returned"];
/**
 * Food bought and never needed. Buying for it again repeats the loss, so it is
 * left out of what a day takes. A remade dish and a staff meal were needed.
 */
export const OVERBOUGHT_REASONS: WasteReason[] = ["spoiled", "unsold"];

export interface WasteEntry {
  id: string;
  ingredient_id: string | null;
  item_id: string | null;
  name: string;
  quantity: number;
  reason: WasteReason;
  note: string | null;
  cost: number | null;
  recorded_by: string;
  created_at: string;
  /** The currency its cost was worked out in. */
  currency: string;
}
