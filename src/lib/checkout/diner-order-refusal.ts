/** Why the database would not save a diner's table order. */
export type DinerOrderRefusal = "sittingClosed" | "notMember" | "payLaterNeedsStaff" | "sittingPayLaterFull";

const REFUSALS: DinerOrderRefusal[] = ["sittingClosed", "notMember", "payLaterNeedsStaff", "sittingPayLaterFull"];

/** The refusal named in a writer's answer, if any. */
export function dinerOrderRefusal(result: object | null | undefined): DinerOrderRefusal | null {
  if (!result) return null;
  return REFUSALS.find(key => (result as Record<string, unknown>)[key] === true) ?? null;
}
