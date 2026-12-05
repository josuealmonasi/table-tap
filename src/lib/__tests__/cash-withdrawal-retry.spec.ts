import { expect, it } from "vitest";
import { id, newer, ref, req, state } from "@/lib/__tests__/write-replay-fixture";

const drawer = await import("@/app/api/cash-drawer/route");

it("a withdrawal retry returns its first movement even after a new shift opens", async () => {
  const body = { kind: "withdrawal", amount: 20, shiftId: id, ref };
  const first = await (await drawer.POST(req(body))).json();
  state.current = newer;
  const second = await (await drawer.POST(req(body))).json();
  expect(second).toEqual(first); expect(state.rows.size).toBe(1);
});
