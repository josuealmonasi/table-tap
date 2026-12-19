import { expect, it } from "vitest";
import { id, ref, req, state } from "@/lib/__tests__/write-replay-fixture";

const purchases = await import("@/app/api/costs/purchases/route");

it.each([
  ["purchase", purchases.POST, { ingredientId: id, packs: 1, total: 20, ref, packSize: 1000 }],
] as const)("%s records the real write once and returns its id on retry", async (_name, post, body) => {
  const first = await post(req(body)); expect(first.status).toBe(200);
  const second = await post(req(body)); expect(second.status).toBe(200);
  expect(await second.json()).toEqual(await first.json()); expect(state.rows.size).toBe(1);
});
