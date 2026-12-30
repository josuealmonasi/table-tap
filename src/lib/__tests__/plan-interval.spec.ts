import { describe, expect, it } from "vitest";
import { post, state, priceCreate, rpc, sessionCreate, subscription, subscriptionList, subscriptionUpdate } from "./billing-checkout-fixture";
import { intervalPrice, monthlyOffer, priceInterval, readInterval } from "@/lib/plan-interval";

const casa = { plan: "casa" as const, monthly_price: 1899, list_price: 1899 };

describe("paying by the year", () => {
  it("is ten months", () => {
    expect(intervalPrice(1499, "year")).toBe(14990);
    expect(intervalPrice(1499, "month")).toBe(1499);
  });
  it("reads only the intervals we sell, and an older page as monthly", () => {
    expect(readInterval(undefined)).toBe("month");
    expect(readInterval("year")).toBe("year");
    for (const bad of ["week", null, 12]) expect(readInterval(bad)).toBeNull();
    expect(priceInterval({ interval: "year", interval_count: 1 })).toBe("year");
    expect(priceInterval({ interval: "month", interval_count: 3 })).toBeNull();
    expect(priceInterval(null)).toBeNull();
  });
  it("keeps a founder's price on their own plan in either interval, and only there", () => {
    const own = { plan: "casa" as const, price: 1499, interval: "month" as const, founder: true };
    expect(monthlyOffer(casa, 3, own)).toBe(1499);
    expect(monthlyOffer(casa, 3, { ...own, price: 14990, interval: "year" })).toBe(1499);
    expect(monthlyOffer(casa, 3, { ...own, plan: "servicio" })).toBe(1899);
    expect(monthlyOffer(casa, 3, { ...own, founder: false })).toBe(1899);
    // A founder is never charged more than somebody arriving today.
    expect(monthlyOffer({ ...casa, monthly_price: 1299 }, 3, own)).toBe(1299);
  });
});

describe("the checkout", () => {
  it("sells a year at the yearly price that was shown", async () => {
    expect((await post("casa", true, 1499000, "year")).status).toBe(200);
    expect(priceCreate).toHaveBeenCalledWith(expect.objectContaining({ unit_amount: 1499000, recurring: { interval: "year" } }), expect.anything());
    expect(sessionCreate).toHaveBeenCalledOnce();
  });
  it("refuses a year at the price of a month, and an interval we do not sell", async () => {
    expect((await post("casa", true, 149900, "year")).status).toBe(409);
    expect((await post("casa", true, 149900, "week")).status).toBe(400);
    expect(priceCreate).not.toHaveBeenCalled();
  });
  it("moves a subscriber to the year on the same plan at their founder price, keeping an announced change alive", async () => {
    Object.assign(state.restaurant, { stripe_subscription_id: "sub_1", plan: "servicio", founding_number: 2, subscribed_price: 599, subscribed_interval: "month" });
    subscriptionList.mockResolvedValue({ data: [subscription()], has_more: false });
    expect((await post("servicio", true, 599000, "year")).status).toBe(200);
    expect(priceCreate).toHaveBeenCalledWith(expect.objectContaining({ unit_amount: 599000, recurring: { interval: "year" } }), expect.anything());
    expect(subscriptionUpdate).toHaveBeenCalledWith("sub_1", expect.objectContaining({
      items: [{ id: "si_1", quantity: 1, price: "price_generated" }], proration_behavior: "always_invoice",
    }), expect.anything());
    expect(rpc).not.toHaveBeenCalledWith("supersede_plan_price_moves_v1", expect.anything());
  });
  it("charges nothing when they already have that plan and interval", async () => {
    Object.assign(state.restaurant, { stripe_subscription_id: "sub_1", plan: "servicio", subscribed_price: 699 });
    subscriptionList.mockResolvedValue({ data: [subscription()], has_more: false });
    expect((await post("servicio")).status).toBe(200);
    expect(subscriptionUpdate).not.toHaveBeenCalled();
  });
});
