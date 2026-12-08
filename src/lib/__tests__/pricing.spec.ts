import { describe, it, expect } from "vitest";
import {
  applyCoupon,
  itemSalePrice,
  MAX_LINE_QTY,
  priceCart,
  tipFor,
  type CartPromo,
  type PriceInput,
} from "@/lib/pricing";
import type { OrderLineItem } from "@/lib/types";
import { couponBase } from "@/lib/coupon-base";
import { discountApprovalQuote } from "@/lib/discount-approval";
import type { CouponRow } from "@/lib/coupon-service";

function line(over: Partial<OrderLineItem> = {}): OrderLineItem {
  return {
    itemId: "taco",
    name: "Taco",
    emoji: "🌮",
    price: 5,
    qty: 1,
    mods: {},
    ...over,
  };
}

function price(over: Partial<PriceInput> = {}) {
  return priceCart({ items: [], servicePct: 0, serviceEnabled: false, ...over });
}

it("rounds exact half-cent coupons the same in preview, application and approval", () => {
  const coupon = { code: "HALF", kind: "percent", value: 50 } as const;
  const saved: CouponRow = { ...coupon, id: "coupon", active: true, staff_only: true, min_subtotal: 0,
    max_uses: null, uses_count: 0, starts_at: null, ends_at: null };
  const orders = [{ total: "2.31", tip: "0.20", service_fee: "0.10" }];
  expect(price({ items: [line({ price: 2.01 })], coupon }).couponDiscount).toBe(1.01);
  expect(applyCoupon(coupon, couponBase(orders))).toBe(1.01);
  expect(discountApprovalQuote(saved, orders, 1, 1.01)).toEqual({ code: "HALF", amount: 1.01 });
});

it("preserves fractional percentages and rounds only the final discount before the cap", () => {
  expect(applyCoupon({ code: "FIXED", kind: "fixed", value: 1.005 }, 2)).toBe(1.01);
  expect(applyCoupon({ code: "PCT", kind: "percent", value: 33.5 }, 3)).toBe(1.01);
  expect(applyCoupon({ code: "HALF", kind: "percent", value: 50 }, couponBase([{ total: 2.005 }]))).toBe(1);
});

describe("itemSalePrice", () => {
  it("takes the percentage off", () => {
    expect(itemSalePrice(13, 50)).toBe(6.5);
    expect(itemSalePrice(5, 20)).toBe(4);
  });

  it("returns the full price with no discount", () => {
    expect(itemSalePrice(13)).toBe(13);
    expect(itemSalePrice(13, 0)).toBe(13);
    expect(itemSalePrice(13, null)).toBe(13);
  });

  it("clamps out-of-range percentages", () => {
    expect(itemSalePrice(10, -5)).toBe(10);
    expect(itemSalePrice(10, 150)).toBe(0);
  });

  it("rounds to cents", () => {
    expect(itemSalePrice(9.99, 33)).toBe(6.69);
  });

  it("agrees with what priceCart charges", () => {
    const r = priceCart({
      items: [line({ price: 13, qty: 2, discountPct: 50 })],
      servicePct: 0,
      serviceEnabled: false,
    });
    expect(r.subtotal).toBe(itemSalePrice(13, 50) * 2);
  });
});

describe("priceCart — basics", () => {
  it("is all zeroes for an empty cart", () => {
    const r = price();
    expect(r).toMatchObject({ grossSubtotal: 0, discount: 0, subtotal: 0, total: 0 });
  });

  it("sums lines and multiplies by quantity", () => {
    const r = price({ items: [line({ qty: 3 })] });
    expect(r.grossSubtotal).toBe(15);
    expect(r.total).toBe(15);
  });

  it("adds extras at full price", () => {
    const r = price({
      items: [line({ extras: [{ id: "e", name: "Cheese", emoji: "🧀", price: 2 }] })],
    });
    expect(r.grossSubtotal).toBe(7);
  });
});

describe("priceCart — item discounts", () => {
  it("halves a 50%-off item and reports the saving", () => {
    const r = price({ items: [line({ discountPct: 50 })] });
    expect(r.itemDiscount).toBe(2.5);
    expect(r.subtotal).toBe(2.5);
    expect(r.grossSubtotal).toBe(5); // gross stays the original price
  });

  it("never discounts extras", () => {
    const r = price({
      items: [
        line({
          discountPct: 50,
          extras: [{ id: "e", name: "Cheese", emoji: "🧀", price: 2 }],
        }),
      ],
    });
    // 2.50 for the taco + 2.00 full-price cheese
    expect(r.subtotal).toBe(4.5);
    expect(r.itemDiscount).toBe(2.5);
  });

  it("ignores an out-of-range discount", () => {
    expect(price({ items: [line({ discountPct: -10 })] }).subtotal).toBe(5);
    expect(price({ items: [line({ discountPct: 0 })] }).subtotal).toBe(5);
  });
});

describe("priceCart — quantity promos", () => {
  const twoForOne: CartPromo = {
    id: "p",
    name: "2x1 Tacos",
    kind: "bogo",
    buyQty: 2,
    payQty: 1,
    itemIds: ["taco"],
  };

  it("applies 2x1 across the cart", () => {
    const r = price({ items: [line({ qty: 2 })], promos: [twoForOne] });
    expect(r.promoDiscount).toBe(5);
    expect(r.subtotal).toBe(5);
  });

  it("counts the same product spread over separate lines", () => {
    const r = price({
      items: [line({ qty: 1, notes: "no onion" }), line({ qty: 1 })],
      promos: [twoForOne],
    });
    expect(r.promoDiscount).toBe(5);
  });

  it("stacks on top of an item discount", () => {
    // 50% off → 2.50 each; 2x1 then makes the pair cost 2.50.
    const r = price({ items: [line({ qty: 2, discountPct: 50 })], promos: [twoForOne] });
    expect(r.itemDiscount).toBe(5);
    expect(r.promoDiscount).toBe(2.5);
    expect(r.subtotal).toBe(2.5);
  });

  it("emits a hint for the next worthwhile step", () => {
    const r = price({ items: [line({ qty: 1 })], promos: [twoForOne] });
    expect(r.hints).toEqual([
      { itemId: "taco", promoName: "2x1 Tacos", addQty: 1, save: 5 },
    ]);
  });

  it("only lets one deal claim a product", () => {
    const other: CartPromo = { ...twoForOne, id: "p2", name: "3x1", buyQty: 3 };
    const r = price({ items: [line({ qty: 2 })], promos: [twoForOne, other] });
    expect(r.promoDiscount).toBe(5); // not double-counted
  });

  it("leaves products the promo doesn't cover alone", () => {
    const r = price({
      items: [line({ itemId: "salad", name: "Salad", qty: 2 })],
      promos: [twoForOne],
    });
    expect(r.promoDiscount).toBe(0);
  });
});

describe("priceCart — coupons", () => {
  it("takes a percentage off", () => {
    const r = price({
      items: [line({ qty: 2 })],
      coupon: { code: "GET-50X", kind: "percent", value: 50 },
    });
    expect(r.couponDiscount).toBe(5);
    expect(r.subtotal).toBe(5);
  });

  it("takes a fixed amount off", () => {
    const r = price({
      items: [line({ qty: 2 })],
      coupon: { code: "OFF-3", kind: "fixed", value: 3 },
    });
    expect(r.subtotal).toBe(7);
  });

  it("stacks on top of promos and item discounts", () => {
    const r = price({
      items: [line({ qty: 2, discountPct: 50 })],
      promos: [
        { id: "p", name: "2x1", kind: "bogo", buyQty: 2, payQty: 1, itemIds: ["taco"] },
      ],
      coupon: { code: "OFF-1", kind: "fixed", value: 1 },
    });
    // 10 gross → 5 item discount → 2.50 promo → 2.50 left → 1 coupon
    expect(r.couponDiscount).toBe(1);
    expect(r.subtotal).toBe(1.5);
  });

  it("can never discount more than the goods are worth", () => {
    const r = price({
      items: [line()],
      coupon: { code: "BIG-100", kind: "fixed", value: 999 },
    });
    expect(r.couponDiscount).toBe(5);
    expect(r.subtotal).toBe(0);
    expect(r.total).toBe(0);
  });

  it("is ignored below the minimum subtotal", () => {
    const r = price({
      items: [line()],
      coupon: { code: "MIN-20", kind: "fixed", value: 5, minSubtotal: 20 },
    });
    expect(r.couponDiscount).toBe(0);
    expect(r.subtotal).toBe(5);
  });
});

describe("priceCart — service fee and tip", () => {
  it("charges the service fee only when it's switched on", () => {
    expect(price({ items: [line()], servicePct: 10 }).serviceFee).toBe(0);
    expect(
      price({ items: [line()], servicePct: 10, serviceEnabled: true }).serviceFee,
    ).toBe(0.5);
  });

  it("bases the service fee on the DISCOUNTED subtotal", () => {
    const r = price({
      items: [line({ qty: 2 })],
      servicePct: 10,
      serviceEnabled: true,
      coupon: { code: "OFF-5", kind: "fixed", value: 5 },
    });
    expect(r.subtotal).toBe(5);
    expect(r.serviceFee).toBe(0.5); // 10% of 5, not of 10
  });

  it("bases the tip percentage on the DISCOUNTED subtotal", () => {
    const r = price({
      items: [line({ qty: 2 })],
      tipPct: 20,
      coupon: { code: "OFF-5", kind: "fixed", value: 5 },
    });
    expect(r.tip).toBe(1); // 20% of 5
  });

  it("charges exactly what the tip chip printed", () => {
    // The chips show the money now, and a chip promising MX$10.00 over a charge
    // of MX$9.80 is worse than one that says nothing. Both go through tipFor
    // on the same base, and this is what says so — including the awkward
    // subtotals, where a percentage of a fraction is where rounding bites.
    for (const items of [[line({ qty: 3 })], [line({ price: 6.99, qty: 7 })]]) {
      for (const pct of [10, 15, 20]) {
        const r = price({ items, tipPct: pct });
        expect(tipFor(r.subtotal, pct), `${pct}% of ${r.subtotal}`).toBe(r.tip);
      }
    }
  });

  it("prefers an exact tip and caps it at the subtotal", () => {
    expect(price({ items: [line()], tipPct: 20, tipAmount: 2 }).tip).toBe(2);
    expect(price({ items: [line()], tipAmount: 999 }).tip).toBe(5);
  });

  it("adds up: subtotal + service + tip", () => {
    const r = price({
      items: [line({ qty: 2 })],
      servicePct: 10,
      serviceEnabled: true,
      tipPct: 10,
    });
    expect(r.subtotal).toBe(10);
    expect(r.serviceFee).toBe(1);
    expect(r.tip).toBe(1);
    expect(r.total).toBe(12);
  });
});

describe("priceCart — combos", () => {
  const combo = line({
    itemId: "combo-1",
    comboId: "combo-1",
    name: "Taco Combo",
    price: 12,
    components: [
      { itemId: "taco", name: "Taco", emoji: "🌮", qty: 1 },
      { itemId: "salad", name: "Salad", emoji: "🥗", qty: 1 },
      { itemId: "drink", name: "Drink", emoji: "🥤", qty: 1 },
    ],
  });

  it("reports what the bundle saved without discounting it twice", () => {
    const withRegular = { ...combo, comboRegular: 15 };
    const r = price({ items: [withRegular] });
    // Shown to the customer: 15 struck through, 12 charged, 3 saved.
    expect(r.promoSavings["combo-1"]).toEqual({ saved: 3, promoName: "Taco Combo" });
    // The money is untouched — the bundle price already IS the discount.
    expect(r.promoDiscount).toBe(0);
    expect(r.subtotal).toBe(12);
    expect(r.total).toBe(12);
  });

  it("scales the reported saving with quantity", () => {
    const r = price({ items: [{ ...combo, comboRegular: 15, qty: 2 }] });
    expect(r.promoSavings["combo-1"].saved).toBe(6);
    expect(r.subtotal).toBe(24);
  });

  it("reports nothing when the bundle is not cheaper", () => {
    const r = price({ items: [{ ...combo, comboRegular: 12 }] });
    expect(r.promoSavings["combo-1"]).toBeUndefined();
  });

  it("charges the bundle price", () => {
    const r = price({ items: [combo] });
    expect(r.subtotal).toBe(12);
  });

  it("is never re-discounted by an item % or a quantity deal", () => {
    const r = price({
      items: [{ ...combo, discountPct: 50 }],
      promos: [
        {
          id: "p",
          name: "2x1",
          kind: "bogo",
          buyQty: 2,
          payQty: 1,
          itemIds: ["combo-1"],
        },
      ],
    });
    expect(r.itemDiscount).toBe(0);
    expect(r.promoDiscount).toBe(0);
    expect(r.subtotal).toBe(12);
  });

  it("still allows a coupon on top", () => {
    const r = price({
      items: [combo],
      coupon: { code: "OFF-2", kind: "fixed", value: 2 },
    });
    expect(r.subtotal).toBe(10);
  });
});

describe("priceCart — money safety", () => {
  it("never returns a negative total", () => {
    const r = price({
      items: [line()],
      coupon: { code: "HUGE", kind: "percent", value: 100 },
      servicePct: 10,
      serviceEnabled: true,
    });
    expect(r.total).toBeGreaterThanOrEqual(0);
  });

  it("keeps everything to two decimals", () => {
    const r = price({
      items: [line({ price: 3.33, qty: 3, discountPct: 33 })],
      servicePct: 7,
      serviceEnabled: true,
      tipPct: 15,
    });
    for (const v of [
      r.grossSubtotal,
      r.discount,
      r.subtotal,
      r.serviceFee,
      r.tip,
      r.total,
    ]) {
      expect(v).toBe(Math.round(v * 100) / 100);
    }
  });

  it("discount always equals the sum of its parts", () => {
    const r = price({
      items: [line({ qty: 3, discountPct: 20 })],
      promos: [
        { id: "p", name: "2x1", kind: "bogo", buyQty: 2, payQty: 1, itemIds: ["taco"] },
      ],
      coupon: { code: "OFF-1", kind: "fixed", value: 1 },
    });
    expect(r.discount).toBeCloseTo(
      r.itemDiscount + r.promoDiscount + r.couponDiscount,
      10,
    );
    expect(r.subtotal).toBeCloseTo(r.grossSubtotal - r.discount, 10);
  });
});

describe("priceCart — quantity deals cover extras", () => {
  const bogo = {
    id: "p",
    name: "2x1",
    kind: "bogo" as const,
    buyQty: 2,
    payQty: 1,
    itemIds: ["taco"],
  };

  it("treats the extra as part of the unit the deal gives away", () => {
    // 5.00 dish + 2.00 extra = a 7.00 unit. Two of them under a 2x1 cost 7.00.
    // The extra used to be charged on both units, landing at 9.00.
    const r = price({
      items: [line({ qty: 2, price: 5, extras: [{ id: "x", name: "Extra", emoji: "🧀", price: 2 }] })],
      promos: [bogo],
    });
    expect(r.grossSubtotal).toBe(14);
    expect(r.promoDiscount).toBe(7);
    expect(r.subtotal).toBe(7);
  });

  it("never takes off more than the cheapest unit was worth", () => {
    // One line carries the extra, one doesn't — the deal frees the plain unit.
    const r = price({
      items: [
        line({
          itemId: "taco",
          qty: 1,
          price: 5,
          extras: [{ id: "x", name: "E", emoji: "🧀", price: 2 }],
        }),
        line({ itemId: "taco", qty: 1, price: 5 }),
      ],
      promos: [bogo],
    });
    expect(r.grossSubtotal).toBe(12);
    expect(r.promoDiscount).toBe(5);
    expect(r.subtotal).toBe(7);
  });
});

describe("how much of one dish a line may hold", () => {
  it("caps a line at 99, however many the request asks for", () => {
    // A phone can send any number; 100,000 desserts was accepted before this.
    const priced = priceCart({
      items: [line({ price: 10, qty: 100_000 })],
      servicePct: 0,
      serviceEnabled: false,
      tipPct: 0,
    });
    expect(priced.lines[0].qty).toBe(MAX_LINE_QTY);
    expect(priced.subtotal).toBe(990);
  });

  it("leaves ordinary quantities alone", () => {
    const priced = priceCart({
      items: [line({ price: 10, qty: 3 })],
      servicePct: 0,
      serviceEnabled: false,
      tipPct: 0,
    });
    expect(priced.subtotal).toBe(30);
  });
});
