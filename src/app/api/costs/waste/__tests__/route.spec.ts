import { expect, it } from "vitest";
import { id, ref, req, state } from "@/lib/__tests__/write-replay-fixture";

const waste = await import("@/app/api/costs/waste/route");

it.each([
  ["waste", waste.POST, { ingredientId: id, quantity: 20, reason: "spoiled", ref }],
] as const)("%s records the real write once and returns its id on retry", async (_name, post, body) => {
  const first = await post(req(body)); expect(first.status).toBe(200);
  const second = await post(req(body)); expect(second.status).toBe(200);
  expect(await second.json()).toEqual(await first.json()); expect(state.rows.size).toBe(1);
});
