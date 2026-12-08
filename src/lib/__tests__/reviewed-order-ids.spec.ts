import { readFileSync } from "node:fs";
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

it("a request from before the list was sent reaches the database with no list, to replay its saved receipt (reviewbills)", async () => {
  rpc.mockClear();
  await recordReviewed({ restaurantId: "r", email: "w@example.com" } as never,
    { tableId: "t", expected: 200, currency: "MXN", orderIds: null }, 200, 0, "cash", "ref");
  expect(rpc.mock.calls[0][1]).toMatchObject({ p_order_ids: null });
});

it("the database answers a list-less request as changed unless its receipt was saved", () => {
  const sql = readFileSync("supabase/schema.sql", "utf8");
  const v2 = sql.split("create or replace function public.collect_table_reviewed_v2(").at(-1)!.split("$$;")[0]!;
  expect(v2).toContain("if p_order_ids is null or not (v_ids <@ p_order_ids) then");
  expect(v2.indexOf("from payments")).toBeLessThan(v2.indexOf("p_order_ids is null"));
});
