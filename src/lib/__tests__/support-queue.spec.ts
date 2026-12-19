import { expect, it } from "vitest";
import { supportDecision, supportQueue, type SupportItem } from "@/lib/support-queue";
import { navItemsFor } from "@/lib/nav";

const discount = (id: string, at: string, amount = 50): SupportItem => ({ kind: "discount", id, createdAt: at, amount, currency: "MXN", tableLabel: "4", code: "X", requestedBy: "w@x", approvalBlocker: null });
const due = (id: string, at: string, amount = 50): SupportItem => ({ kind: "refundDue", id, createdAt: at, amount, currency: "MXN", tableLabel: null, accountName: null, feeOnly: false });
const refund = (id: string, at: string, source: "stripe" | "cash" | "terminal" | "review" = "stripe", amount = 50): Extract<SupportItem, { kind: "orderRefund" }> =>
  ({ kind: "orderRefund", id, createdAt: at, amount, currency: "MXN", tableLabel: null, orderId: null, source, status: "pending", outstandingAmount: amount });

it("queues every kind in arrival order, oldest first (owner 2026-12-04: FIFO, never re-sorted)", () => {
  const queue = supportQueue([due("b", "2026-12-04T10:02:00Z"), refund("c", "2026-12-04T10:03:00Z"), discount("a", "2026-12-04T10:01:00Z")]);
  expect(queue.map(i => i.id)).toEqual(["a", "b", "c"]);
});

it("keeps one order for requests made in the same instant", () => {
  const at = "2026-12-04T10:00:00Z";
  expect(supportQueue([due("z", at), discount("m", at)]).map(i => i.id)).toEqual(["m", "z"]);
  expect(supportQueue([discount("m", at), due("z", at)]).map(i => i.id)).toEqual(["m", "z"]);
});

it("offers Support only what the routes let it decide", () => {
  expect(supportDecision(discount("a", "t", 1000), 1000)).toBe("decide");
  expect(supportDecision(discount("a", "t", 1000.01), 1000)).toBe("overLimit");
  expect(supportDecision(due("a", "t", 2000), 1000)).toBe("overLimit");
  expect(supportDecision(refund("a", "t", "stripe", 10), 1000)).toBe("decide");
  expect(supportDecision({ ...refund("a", "t"), status: "review" }, 1000)).toBe("manager");
  // Cash goes back from a drawer, and a review is a manager's: never Support's.
  for (const source of ["cash", "terminal", "review"] as const) expect(supportDecision(refund("a", "t", source, 10), 1000)).toBe("manager");
});

it("gives Support its queue and nothing else in the navigation", () => {
  expect(navItemsFor("support").map(i => i.href)).toEqual(["/dashboard/support"]);
});
