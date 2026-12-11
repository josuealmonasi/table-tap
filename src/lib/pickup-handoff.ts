import { createAdminClient } from "@/lib/supabase/admin";

/** What hand_over_pickup_v1 answered. */
export interface HandoffResult {
  outcome: "handed" | "forbidden" | "missing" | "not_ready" | "resolved" | "inactive" | "invalid";
  replay?: boolean;
  orderId?: string;
  ref?: string;
}

/** What resolve_pickup_no_show_v1 answered; a refused return is `refund_<outcome>`. */
export interface NoShowResult {
  outcome: string;
  replay?: boolean;
  decision?: "refund" | "keep";
  adjustment?: string | null;
  dueAt?: string;
}

/** A handoff reference as typed or read out: five characters, upper case. */
export function normalRef(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const ref = value.trim().toUpperCase();
  return /^[ACDEFHJKMNPRTUVWXY34679]{5}$/.test(ref) ? ref : null;
}

/** The refusal each handoff outcome is explained with, and its status. */
export const HANDOFF_REFUSAL: Record<string, [string, number]> = {
  forbidden: ["apiErr.forbidden", 403],
  missing: ["apiErr.pickupNotFound", 404],
  not_ready: ["apiErr.pickupNotReady", 409],
  resolved: ["apiErr.pickupNoShowRecorded", 409],
  inactive: ["apiErr.pickupCancelled", 409],
  invalid: ["apiErr.invalidRequest", 400],
};

/** The refusal each no-show outcome is explained with, and its status. */
export function noShowRefusal(outcome: string): [string, number] {
  const known: Record<string, [string, number]> = {
    forbidden: ["apiErr.forbidden", 403],
    missing: ["apiErr.orderNotFound", 404],
    handed: ["apiErr.pickupHandedOver", 409],
    inactive: ["apiErr.pickupCancelled", 409],
    not_ready: ["apiErr.pickupNotReady", 409],
    early: ["apiErr.pickupNoShowEarly", 409],
    decided: ["apiErr.pickupNoShowDecided", 409],
    invalid: ["apiErr.invalidRequest", 400],
    refund_review: ["apiErr.refundReviewRequired", 409],
  };
  if (known[outcome]) return known[outcome];
  return outcome.startsWith("refund_") ? ["apiErr.pickupNoShowRefund", 409] : ["apiErr.verifyOrders", 503];
}

export async function handOverPickup(restaurantId: string, userId: string, actor: string, ref: string): Promise<HandoffResult> {
  const { data, error } = await createAdminClient().rpc("hand_over_pickup_v1", {
    p_restaurant: restaurantId, p_actor_user: userId, p_actor: actor, p_ref: ref,
  });
  if (error || !data) throw new Error(`pickup handoff: ${error?.message ?? "no answer"}`);
  return data as HandoffResult;
}

export async function resolveNoShow(
  restaurantId: string, userId: string, actor: string,
  request: { orderId: string; decision: "refund" | "keep"; reason: string; ref: string },
): Promise<NoShowResult> {
  const { data, error } = await createAdminClient().rpc("resolve_pickup_no_show_v1", {
    p_restaurant: restaurantId, p_actor_user: userId, p_actor: actor, p_order: request.orderId,
    p_decision: request.decision, p_reason: request.reason, p_ref: request.ref,
  });
  if (error || !data) throw new Error(`pickup no-show: ${error?.message ?? "no answer"}`);
  return data as NoShowResult;
}
