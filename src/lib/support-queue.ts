// ============================================================================
// Support's one queue (backlog 114, owner 2026-12-04): every request waiting
// for a decision — a waiter's discount, a card payment owed back, a card
// refund to finish — in the order it arrived, oldest first, never re-sorted.
// ============================================================================

export type SupportItem =
  | { kind: "discount"; id: string; createdAt: string; amount: number; currency: string | null;
      tableLabel: string | null; code: string; requestedBy: string }
  | { kind: "refundDue"; id: string; createdAt: string; amount: number; currency: string | null;
      tableLabel: string | null; accountName: string | null; feeOnly: boolean }
  | { kind: "orderRefund"; id: string; createdAt: string; amount: number; currency: string | null;
      tableLabel: string | null; orderId: string | null; source: "stripe" | "cash" | "terminal" | "review" };

/** What Support may do with one request. */
export type SupportDecision = "decide" | "overLimit" | "manager";

/**
 * First come, first served: by arrival, the id breaking a tie so two requests
 * made in the same instant keep one order between loads.
 */
export function supportQueue(items: SupportItem[]): SupportItem[] {
  return [...items].sort((a, b) => a.createdAt === b.createdAt ? a.id.localeCompare(b.id)
    : a.createdAt < b.createdAt ? -1 : 1);
}

/**
 * The same rules the routes enforce (`actingDecider`), so the screen never
 * offers a button the server refuses: above the owner's limit it is a
 * manager's; cash goes back by hand from a drawer, which Support does not
 * work; a refund under review is a manager's too.
 */
export function supportDecision(item: SupportItem, limit: number): SupportDecision {
  if (item.kind === "orderRefund" && item.source !== "stripe") return "manager";
  return item.amount > limit ? "overLimit" : "decide";
}
