import { expect, it } from "vitest";
import { id, newer, ref, req, state } from "@/lib/__tests__/write-replay-fixture";

const shifts = await import("@/app/api/cash-shift/route");

it("retries the reviewed close without closing the newer shift", async () => {
  const body = { action: "close", shiftId: id, ref, counted: 100, confirm: true };
  const first = await shifts.POST(req(body)); expect(first.status).toBe(200);
  state.current = newer;
  const second = await shifts.POST(req(body)); expect(second.status).toBe(200);
  expect(await second.json()).toEqual(await first.json()); expect(state.current).toBe(newer);
});

it("refuses a stale reviewed shift before touching the newer drawer", async () => {
  state.current = newer;
  const res = await shifts.POST(req({ action: "close", shiftId: id, ref, counted: 100, confirm: true }));
  expect(res.status).toBe(409); expect(await res.json()).toEqual({ error: "apiErr.shiftChanged" });
  expect(state.current).toBe(newer); expect(state.rows.size).toBe(0);
});
