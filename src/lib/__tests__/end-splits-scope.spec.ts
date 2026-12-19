import { expect, it, vi } from "vitest";

// reviewbills 6: an expired sitting already has a close time, so collecting a
// dollar order there ended the part-paid peso split beside it.
const state = vi.hoisted(() => ({
  splits: [] as { id: string; order_ids: string[] }[],
  owing: [] as { id: string }[],
  ended: [] as string[],
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ from: (table: string) => {
  let updating = false; let ids: string[] = [];
  const q: Record<string, unknown> = {
    select: () => q, eq: () => q, not: () => q, is: () => q,
    update: () => { updating = true; return q; },
    in: (column: string, values: string[]) => { if (column === "id") ids = values; return q; },
    then: (resolve: (v: unknown) => unknown) => {
      if (updating) { state.ended.push(...ids); return Promise.resolve({ error: null }).then(resolve); }
      return Promise.resolve({ data: table === "bill_splits" ? state.splits : state.owing, error: null }).then(resolve);
    },
  };
  return q;
} }) }));
import { endSplitsFor } from "@/lib/split-service";

it("ends only the split whose own orders are all settled", async () => {
  state.splits = [{ id: "peso", order_ids: ["mxn"] }, { id: "dollar", order_ids: ["usd"] }, { id: "legacy", order_ids: [] }];
  state.owing = [{ id: "mxn" }];
  state.ended = [];
  await endSplitsFor("sitting");
  expect(state.ended.sort()).toEqual(["dollar", "legacy"]);
});

it("ends nothing when every split still has an order owed", async () => {
  state.splits = [{ id: "peso", order_ids: ["mxn"] }];
  state.owing = [{ id: "mxn" }];
  state.ended = [];
  await endSplitsFor("sitting");
  expect(state.ended).toEqual([]);
});
