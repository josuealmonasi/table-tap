import { expect, it } from "vitest";
import { id, ref, req, state } from "@/lib/__tests__/write-replay-fixture";

const counts = await import("@/app/api/costs/counts/route");

it("retrying a count after a delivery keeps its original answer and cutoff", async () => {
  const body = { counts: [{ ingredientId: id, counted: 1000 }], ref };
  const first = await (await counts.POST(req(body))).json();
  state.movement = 1000;
  expect(await (await counts.POST(req(body))).json()).toEqual(first);
  expect(state.rows.size).toBe(1);
});
