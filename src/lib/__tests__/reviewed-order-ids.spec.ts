import { expect, it, vi } from "vitest";

const rpc = vi.fn<(name: string, args: Record<string, unknown>) => Promise<unknown>>(async () => ({ data: { outcome: "changed", owed: 300, currency: "MXN" }, error: null }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ rpc }) }));

import { reviewedOrderIds } from "@/lib/reviewed-order-ids";
import { recordReviewed } from "@/lib/reviewed-collection";

const A = "11111111-1111-4111-8111-111111111111";

it("accepts only a short list of order ids (sweep-bills 1)", () => {
  expect(reviewedOrderIds([A])).toEqual([A]);
  expect(reviewedOrderIds([])).toEqual([]);
  expect(reviewedOrderIds(undefined)).toBeNull();
  expect(reviewedOrderIds(["not-a-uuid"])).toBeNull();
  expect(reviewedOrderIds(Array(501).fill(A))).toBeNull();
});

it("sends the reviewed orders and reports an order added since as changed (sweep-bills 1)", async () => {
  // A waiter reviewed MX$200, a new round landed, and the collection would
  // have closed the new round as paid with the old total.
  const r = await recordReviewed({ restaurantId: "r", email: "w@example.com" } as never,
    { tableId: "t", expected: 200, currency: "MXN", orderIds: [A] }, 200, 0, "cash", "ref");
  expect(rpc.mock.calls[0][0]).toBe("collect_table_reviewed_v2");
  expect(rpc.mock.calls[0][1]).toMatchObject({ p_order_ids: [A] });
  expect(r).toMatchObject({ changed: true, owed: 300 });
});
