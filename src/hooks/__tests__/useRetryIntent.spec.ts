import { expect, it, vi } from "vitest";
vi.mock("react", () => ({ useEffect: vi.fn(), useRef: (value: unknown) => ({ current: value }), useState: (value: unknown) => [value, vi.fn()] }));
const { refusalSettles, useRetryIntent } = await import("@/hooks/useRetryIntent");

it("says nothing is unconfirmed while the first send is still on its way", () => {
  // «Este pedido no se confirmó» over «Guardando…» read as an order that had
  // failed while it was being placed (production, 2026-10-22).
  const attempt = useRetryIntent();
  expect(attempt.unconfirmed()).toBe(false);
  attempt.body({ items: ["apple pie"] });
  expect(attempt.sending()).toBe(true);
  expect(attempt.unconfirmed()).toBe(false);
  // The send ended with no answer: now it is unconfirmed.
  attempt.ended();
  expect(attempt.sending()).toBe(false);
  expect(attempt.unconfirmed()).toBe(true);
  // And it stays so through the retry, while that send is on its way.
  attempt.body({ items: ["apple pie"] });
  expect(attempt.unconfirmed()).toBe(true);
  attempt.ended();
  attempt.clear();
  expect(attempt.unconfirmed()).toBe(false);
});

it("a form reopened mid-send still knows the send is out (cross-review of batch 5)", () => {
  // The request and its sending state live in the parent hook; a remounted
  // form with busy=false used to show the warning before any reply.
  const attempt = useRetryIntent();
  attempt.body({ packs: 1, total: 100 });
  // The form closes and reopens here; nothing it holds is consulted.
  expect(attempt.unconfirmed()).toBe(false);
  expect(attempt.sending()).toBe(true);
});

it("a first send settles on any refusal; a retry never does on its own", () => {
  // The first send is the only request that ever carried its reference.
  for (const status of [400, 401, 402, 403, 404, 409, 410, 422, 429]) expect(refusalSettles(status), String(status)).toBe(true);
  // A timeout or a server error can arrive while the work goes on.
  for (const status of [408, 425, 500, 502, 503]) expect(refusalSettles(status), String(status)).toBe(false);
  // A retry follows a lost reply: the first request may have committed, or
  // may still commit after this refusal, even one the writer gave.
  for (const status of [400, 401, 402, 403, 404, 408, 409, 410, 422, 425, 429, 503]) {
    expect(refusalSettles(status, true), `retry ${status}`).toBe(false);
  }
});
