import { describe, expect, it } from "vitest";
import {
  assignableRoles,
  can,
  keepsEverything,
  launchSaving,
  cheapestWith,
  dashboardFrozen,
  hasRoom,
  nextPlan,
  orderFeeCents,
  planFor,
  remaining,
  trialDaysLeft,
  type PlanLimits,
} from "@/lib/plan";

/**
 * The seeded catalog, trimmed to what these tests ask about.
 *
 * A second copy of what `plan_limits` holds, which is two places that have to
 * agree — so when the seed moves, this moves with it. `fee_cap` is carried
 * here because the ceiling is the half of the price that bites: uncapped, the
 * FREE tier was the most expensive plan we sold.
 */
const CATALOG: PlanLimits[] = [
  {
    plan: "carta",
    rank: 0,
    monthly_price: 0,
    order_fee: 3,
    max_tables: 0,
    max_staff: 2,
    max_menus: 1,
    max_items: 30,
    allows_dine_in: false,
    allows_promotions: false,
    allows_coupons: false,
    allows_staff_discounts: false,
    fee_cap: 699,
  },
  {
    plan: "servicio",
    rank: 1,
    monthly_price: 699,
    order_fee: 1.5,
    max_tables: 25,
    max_staff: 10,
    max_menus: 3,
    max_items: null,
    allows_dine_in: true,
    allows_promotions: true,
    allows_coupons: false,
    allows_staff_discounts: false,
  },
  {
    plan: "casa",
    rank: 2,
    monthly_price: 1499,
    order_fee: 0.75,
    max_tables: null,
    max_staff: null,
    max_menus: null,
    max_items: null,
    allows_dine_in: true,
    allows_promotions: true,
    allows_coupons: true,
    allows_staff_discounts: true,
  },
];

const carta = CATALOG[0];
const servicio = CATALOG[1];
const casa = CATALOG[2];

describe("what a tier includes", () => {
  it("keeps dine-in behind the paid tiers", () => {
    expect(can(carta, "dineIn")).toBe(false);
    expect(can(servicio, "dineIn")).toBe(true);
  });

  it("keeps coupons above the entry tier", () => {
    expect(can(servicio, "coupons")).toBe(false);
    expect(can(casa, "coupons")).toBe(true);
  });
});

describe("ceilings", () => {
  it("asks about the next one, not the current count", () => {
    // 25 tables on Servicio means the 26th is refused, not the 25th.
    expect(hasRoom(24, 25)).toBe(true);
    expect(hasRoom(25, 25)).toBe(false);
  });

  it("treats null as unlimited", () => {
    expect(hasRoom(9999, null)).toBe(true);
    expect(remaining(9999, null)).toBeNull();
  });

  it("never reports a negative remainder", () => {
    // A restaurant downgraded below what it already has keeps its rows; the
    // counter has to read 0, not -4.
    expect(remaining(14, 10)).toBe(0);
  });

  it("refuses the first table on a tier without dine-in", () => {
    expect(hasRoom(0, carta.max_tables)).toBe(false);
  });
});

describe("billing health", () => {
  it("freezes the dashboard only when locked", () => {
    expect(dashboardFrozen("trialing")).toBe(false);
    expect(dashboardFrozen("active")).toBe(false);
    // Past due is a conversation, not a shutdown.
    expect(dashboardFrozen("past_due")).toBe(false);
    expect(dashboardFrozen("locked")).toBe(true);
  });
});

describe("the platform's cut", () => {
  it("is the tier's flat fee on an ordinary order", () => {
    const table = 30_000; // MX$300
    expect(orderFeeCents(carta, table)).toBe(300);
    expect(orderFeeCents(servicio, table)).toBe(150);
    expect(orderFeeCents(casa, table)).toBe(75);
  });

  it("never takes more than a twentieth of a small order", () => {
    // MX$3 off a MX$20 coffee is a share of the coffee, not a fee.
    expect(orderFeeCents(carta, 2000)).toBe(100);
    expect(orderFeeCents(carta, 500)).toBe(25);
    // The full fee from MX$60 on Carta, MX$30 on Servicio, MX$15 on Casa.
    expect(orderFeeCents(carta, 6000)).toBe(300);
    expect(orderFeeCents(carta, 5999)).toBe(299);
    expect(orderFeeCents(servicio, 3000)).toBe(150);
    expect(orderFeeCents(casa, 1500)).toBe(75);
  });

  it("is capped on the food, so a tip can't raise what we take", () => {
    // A MX$5 coffee with a MX$20 tip is still a MX$5 order. Passing the
    // amount charged instead of the food is what let the cap drift.
    const food = 500;
    const withTip = 2500;
    expect(orderFeeCents(carta, food)).toBe(25);
    expect(orderFeeCents(carta, withTip)).toBe(125);
  });

  it("charges nothing when the tier includes it, or when there is nothing to charge", () => {
    expect(orderFeeCents({ ...casa, order_fee: 0 }, 30_000)).toBe(0);
    expect(orderFeeCents(casa, 0)).toBe(0);
    expect(orderFeeCents(casa, -100)).toBe(0);
  });
});

describe("trial countdown", () => {
  const now = new Date("2026-08-17T12:00:00Z");

  it("rounds part-days up, because a trial with hours left is still a trial", () => {
    expect(trialDaysLeft("2026-08-17T16:00:00Z", now)).toBe(1);
    expect(trialDaysLeft("2026-08-27T12:00:00Z", now)).toBe(10);
  });

  it("reads 0 once it has passed, and 0 when there was never one", () => {
    expect(trialDaysLeft("2026-08-16T12:00:00Z", now)).toBe(0);
    expect(trialDaysLeft(null, now)).toBe(0);
  });
});

describe("what to offer next", () => {
  it("points at the next tier up", () => {
    expect(nextPlan(CATALOG, "carta")?.plan).toBe("servicio");
    expect(nextPlan(CATALOG, "servicio")?.plan).toBe("casa");
  });

  it("has nothing to offer at the top", () => {
    expect(nextPlan(CATALOG, "casa")).toBeUndefined();
  });

  it("names the cheapest tier that unlocks a feature", () => {
    // A lock should say "coupons come with Casa", not "upgrade".
    expect(cheapestWith(CATALOG, "coupons")?.plan).toBe("casa");
    expect(cheapestWith(CATALOG, "dineIn")?.plan).toBe("servicio");
  });

  it("finds a plan by name, and admits when it can't", () => {
    expect(planFor(CATALOG, "casa")).toBe(casa);
    expect(planFor(CATALOG, "grupo")).toBeUndefined();
  });
});

describe("the monthly ceiling on our own fee", () => {
  const capped = { ...servicio, fee_cap: 600 };
  const table = 30_000; // MX$300

  it("charges the flat fee while there is room under it", () => {
    expect(orderFeeCents(capped, table, 0)).toBe(150);
    expect(orderFeeCents(capped, table, 40_000)).toBe(150);
  });

  it("takes only what is left when the month is nearly done", () => {
    // MX$599.20 already taken this month: the last 80 centavos, not 1.50.
    expect(orderFeeCents(capped, table, 59_920)).toBe(80);
  });

  it("stops at the ceiling instead of going past it", () => {
    expect(orderFeeCents(capped, table, 60_000)).toBe(0);
    expect(orderFeeCents(capped, table, 75_000)).toBe(0);
  });

  it("keeps charging where a tier has no ceiling", () => {
    expect(orderFeeCents({ ...servicio, fee_cap: null }, table, 999_999)).toBe(150);
  });

  it("never lets the free tier outprice a paid one", () => {
    // Carta was uncapped at MX$3 an order, which made the FREE tier the most
    // expensive plan we sold: a thousand orders billed MX$3,000, against a
    // Servicio ceiling of MX$1,749 and a Casa ceiling of MX$2,399. The
    // restaurant paying it had thirty dishes and no tables. A free tier that
    // punishes the restaurants doing well on it loses them instead of
    // converting them, so its ceiling is one Servicio subscription: past that
    // they are paying Servicio money and should simply be sold Servicio.
    const month = (limits: PlanLimits, orders: number): number => {
      let taken = 0;
      for (let i = 0; i < orders; i++) taken += orderFeeCents(limits, 30_000, taken);
      return taken;
    };
    const busy = 1000;
    expect(month(carta, busy)).toBeLessThanOrEqual(69_900);
    // And below what a Servicio restaurant pays all in, at the same volume.
    expect(month(carta, busy)).toBeLessThan(69_900 + month(servicio, busy));
  });
});

describe("launch pricing", () => {
  it("reports what a restaurant is saving while the offer lasts", () => {
    expect(launchSaving({ ...servicio, monthly_price: 699, list_price: 899 })).toBe(200);
  });

  it("reports nothing when the plan is at its full price", () => {
    expect(launchSaving({ ...servicio, monthly_price: 899, list_price: 899 })).toBe(0);
    expect(launchSaving({ ...servicio, list_price: null })).toBe(0);
    expect(launchSaving({ ...casa, list_price: undefined })).toBe(0);
  });
});

describe("Caja: the register on its own", () => {
  // Trimmed from the seed: the flags these questions turn on.
  const base = {
    order_fee: 0, max_menus: 3, max_items: null,
    allows_coupons: false, allows_staff_discounts: false,
  };
  const tiers: PlanLimits[] = [
    { ...base, plan: "carta", rank: 0, monthly_price: 0, max_tables: 0, max_staff: 2,
      allows_dine_in: false, allows_promotions: false },
    { ...base, plan: "caja", rank: 1, monthly_price: 399, max_tables: 0, max_staff: 5,
      allows_dine_in: false, allows_promotions: true, allows_pos: true, allows_inventory: true,
      allows_loyalty: true, allows_online_ordering: false, allows_kitchen_board: false },
    { ...base, plan: "servicio", rank: 2, monthly_price: 699, max_tables: 15, max_staff: 10,
      allows_dine_in: true, allows_promotions: true, allows_pos: true, allows_inventory: true,
      allows_loyalty: true, allows_waiter_service: true, allows_deferred_payment: true },
    { ...base, plan: "casa", rank: 3, monthly_price: 1499, max_tables: 50, max_staff: null,
      allows_dine_in: true, allows_promotions: true, allows_pos: true, allows_inventory: true,
      allows_loyalty: true, allows_waiter_service: true, allows_deferred_payment: true,
      allows_coupons: true, allows_staff_discounts: true, allows_menu_schedules: true },
  ];
  const [cartaTier, caja, servicioTier] = tiers;

  it("has the register, and no ordering from the phone and no kitchen board", () => {
    expect(can(caja, "pos")).toBe(true);
    expect(can(caja, "onlineOrdering")).toBe(false);
    expect(can(caja, "kitchenBoard")).toBe(false);
  });

  it("reads a tier that never mentions the new columns as having both, as every tier did", () => {
    expect(can(cartaTier, "onlineOrdering")).toBe(true);
    expect(can(cartaTier, "kitchenBoard")).toBe(true);
  });

  it("is no upgrade from Carta, which it would take the diner's phone away from", () => {
    expect(keepsEverything(caja, cartaTier)).toBe(false);
    expect(nextPlan(tiers, "carta")?.plan).toBe("servicio");
  });

  it("upgrades to Servicio, which keeps everything it has — the visit card included", () => {
    expect(keepsEverything(servicioTier, caja)).toBe(true);
    expect(nextPlan(tiers, "caja")?.plan).toBe("servicio");
  });

  it("is what a lock names for the till only to a restaurant it would take nothing from", () => {
    expect(cheapestWith(tiers, "pos")?.plan).toBe("caja");
    expect(cheapestWith(tiers, "pos", cartaTier)?.plan).toBe("servicio");
    expect(cheapestWith(tiers, "promotions", cartaTier)?.plan).toBe("servicio");
  });

  it("hands out only the roles it has a screen for", () => {
    expect(assignableRoles(caja)).toEqual(["cashier", "support", "manager", "owner"]);
    expect(assignableRoles(servicioTier)).toEqual(["kitchen", "waiter", "cashier", "support", "manager", "owner"]);
    expect(assignableRoles(null)).toHaveLength(6);
  });

  it("offers order ahead only on a tier that says so, and names Servicio for it", () => {
    const withPickup = tiers.map(t => ({ ...t, allows_pickup: ["servicio", "casa"].includes(t.plan) }));
    expect(can(caja, "pickup")).toBe(false);
    expect(can(withPickup[1], "pickup")).toBe(false);
    expect(can(withPickup[2], "pickup")).toBe(true);
    expect(cheapestWith(withPickup, "pickup")?.plan).toBe("servicio");
    // Caja to Servicio still keeps everything Caja has.
    expect(nextPlan(withPickup, "caja")?.plan).toBe("servicio");
  });
});
