import { apiError } from "@/lib/api-error";
import { parsePlanLimit, planLimitText } from "@/lib/plan-error";
import { planLabel } from "@/lib/plan";

/** Use the ceiling reported by the write that held the seat lock. */
export function staffSeatWriteRefusal(error: { message: string } | null) {
  const hit = parsePlanLimit(error?.message);
  if (hit?.kind !== "staff" && hit?.kind !== "support") return null;
  const { key, vars } = planLimitText(hit);
  return apiError(key, 403, { ...vars, plan: planLabel(hit.plan) });
}
