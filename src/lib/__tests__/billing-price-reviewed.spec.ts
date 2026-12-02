import { expect, it } from "vitest";
import { post, state, priceCreate, subscriptionUpdate } from "./billing-checkout-fixture";

it("refuses a tier chosen at a founding price the page no longer shows (E3)", async () => {
  state.taken = 50;
  const res = await post();
  expect(res.status).toBe(409);
  expect(await res.json()).toEqual({ error: "apiErr.billingPriceChanged" });
  expect(priceCreate).not.toHaveBeenCalled();
  expect(subscriptionUpdate).not.toHaveBeenCalled();
});

it("goes ahead at each price the owner confirms", async () => {
  expect((await post()).status).toBe(200);
  state.taken = 50;
  expect((await post("casa", false)).status).toBe(200);
  expect(priceCreate.mock.calls.map(([price]) => price.unit_amount)).toEqual([149900, 189900]);
});
