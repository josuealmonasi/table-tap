import { describe, expect, it } from "vitest";
import { heldApprovalCharge, offlineCharge, offlineDrift, offlineLines, OFFLINE_MAX_AGE_DAYS } from "@/lib/offline-sale";
import { replayBody, type HeldSale } from "@/lib/offline-sales";
import { offlineReceipt } from "@/lib/offline-receipt";

const NOW = Date.parse("2026-10-15T18:00:00Z");
const charge = (over: Record<string, unknown> = {}) => ({
  at: "2026-10-15T17:30:00Z", subtotal: 100, serviceFee: 10, tip: 5, discount: 0, total: 115, ...over,
});

describe("what an offline sale charged", () => {
  it("accepts a charge whose figures add up, at a time just past", () => {
    expect(offlineCharge(charge(), NOW)).toEqual({ ...charge(), at: "2026-10-15T17:30:00.000Z" });
  });

  it("refuses figures that do not add up", () => {
    expect(offlineCharge(charge({ total: 120 }), NOW)).toBeNull();
    expect(offlineCharge(charge({ tip: -5, total: 105 }), NOW)).toBeNull();
    expect(offlineCharge(charge({ subtotal: "lots" }), NOW)).toBeNull();
  });

  it("refuses a sale from the future, or from too long ago", () => {
    expect(offlineCharge(charge({ at: "2026-10-15T19:00:00Z" }), NOW)).toBeNull();
    // A device clock a minute ahead is a clock, not a sale from the future.
    expect(offlineCharge(charge({ at: "2026-10-15T18:01:00Z" }), NOW)).not.toBeNull();
    const old = new Date(NOW - (OFFLINE_MAX_AGE_DAYS + 1) * 86_400_000).toISOString();
    expect(offlineCharge(charge({ at: old }), NOW)).toBeNull();
    expect(offlineCharge(charge({ at: "yesterday" }), NOW)).toBeNull();
  });

  it("keeps a float the till added up, rounded to centavos", () => {
    expect(offlineCharge(charge({ subtotal: 3, serviceFee: 0.30000000000000004, tip: 0, total: 3.3 }), NOW)?.serviceFee).toBe(0.3);
  });
});

describe("the difference from today's menu", () => {
  it("is what was collected less what the menu prices it at", () => {
    expect(offlineDrift(115, 110)).toBe(5);
    expect(offlineDrift(100, 100)).toBe(0);
    expect(offlineDrift(115, null)).toBeNull();
  });
});

describe("the till's own lines, for a dish the menu no longer has", () => {
  it("keeps Milk = Oat on every component of two offline combos", () => {
    const lines = offlineLines([1, 2].map(n => ({
      itemId: `combo-${n}`, comboId: `combo-${n}`, name: "Breakfast", price: 100, qty: 1,
      components: [{ itemId: "latte", qty: 2, mods: { Milk: "Oat", Extras: ["Shot", 3] } }],
    })));
    expect(lines.map(l => l.components?.[0].mods)).toEqual([
      { Milk: "Oat", Extras: ["Shot"] }, { Milk: "Oat", Extras: ["Shot"] },
    ]);
  });

  it("keeps names and prices bounded, and drops what is not a line", () => {
    const lines = offlineLines([
      { itemId: "x", name: "Croissant de almendra", emoji: "🥐", price: 45, qty: 2, mods: { Tamaño: "Grande", Extras: ["Miel", 3] } },
      { itemId: "y", name: "x".repeat(200), price: -3, qty: 1 },
      { itemId: "z", qty: 0 },
      "nonsense",
    ]);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({ name: "Croissant de almendra", price: 45, qty: 2, mods: { Tamaño: "Grande", Extras: ["Miel"] } });
    expect(lines[1].name).toHaveLength(80);
    expect(lines[1].price).toBe(0);
  });

  it("keeps a combo's parts as sold, and drops parts that are not dishes", () => {
    const [combo] = offlineLines([{
      itemId: "promo-1", name: "Combo", price: 150, qty: 2, mods: {}, comboId: "promo-1", discountPct: 10,
      components: [{ itemId: "burger", name: "Burger", qty: 1 }, { itemId: "fries", name: "Fries", qty: 1 }, { itemId: "", qty: 1 }, { itemId: "soda", qty: 0 }],
    }]);
    expect(combo).toMatchObject({ comboId: "promo-1", discountPct: 10 });
    expect(combo.components?.map(c => c.itemId)).toEqual(["burger", "fries"]);
  });
});

describe("what a held sale sends", () => {
  it("carries its reference, its time and what it charged, and asks for no receipt", () => {
    const sale: HeldSale = {
      posRef: "4f6c2a1e-0d3b-4c7a-9b8e-1a2b3c4d5e6f", restaurantId: "r", at: "2026-10-15T17:30:00.000Z",
      method: "card", items: [], terminalRef: "AUT 1", currency: "MXN",
      charge: { subtotal: 100, serviceFee: 10, tip: 5, discount: 0, total: 115 },
    };
    expect(replayBody(sale)).toMatchObject({
      posRef: sale.posRef, restaurantId: "r", method: "card", terminalRef: "AUT 1", currency: "MXN", noReceipt: true,
      offline: { at: sale.at, subtotal: 100, serviceFee: 10, tip: 5, discount: 0, total: 115 },
    });
  });
});

describe("the receipt printed offline", () => {
  it("carries the code the sale will have, from its reference", () => {
    const html = offlineReceipt(
      {
        posRef: "4f6c2a1e-0d3b-4c7a-9b8e-1a2b3c4d5e6f", at: "2026-10-15T17:30:00.000Z",
        lines: [{ itemId: "x", name: "Latte", emoji: "☕", price: 58, qty: 1, mods: {} }],
        charge: { subtotal: 58, serviceFee: 0, tip: 0, discount: 0, total: 58 }, method: "cash", currency: "MXN",
      },
      { name: "Café", timeZone: "America/Mexico_City", locale: "es-MX" },
      (key, vars) => `${key} ${JSON.stringify(vars ?? {})}`,
    );
    expect(html).toContain("Latte");
    expect(html).toContain("ORD-4F6C2A");
  });
});

describe("the tax rate a held sale was rung under (C6, end-to-end review)", () => {
  const base = { at: new Date().toISOString(), subtotal: 116, serviceFee: 0, tip: 0, discount: 0, total: 116 };
  it("keeps the rate the till saved", () => {
    expect(offlineCharge({ ...base, taxPct: 0 })?.taxPct).toBe(0);
    expect(offlineCharge({ ...base, taxPct: 16 })?.taxPct).toBe(16);
  });
  it("ignores a rate that cannot be one, and leaves older receipts without it", () => {
    expect(offlineCharge({ ...base, taxPct: 160 })).not.toHaveProperty("taxPct");
    expect(offlineCharge({ ...base, taxPct: "16" })).not.toHaveProperty("taxPct");
    expect(offlineCharge(base)).not.toHaveProperty("taxPct");
  });
});

describe("held receipts that stored their amounts as text", () => {
  const text = (o: Record<string, unknown> = {}) => ({ at: "2026-10-15T17:30:00Z", subtotal: "120.50", serviceFee: "0", tip: "0", discount: "0", total: "120.50", ...o });
  it("a manager's approval accepts plain decimals with at most 2 places and returns numbers", () => {
    const c = heldApprovalCharge(text(), NOW);
    expect(c?.subtotal).toBe(120.5);
    expect(c?.total).toBe(120.5);
  });
  it("approval still rejects 3 decimals, non-numbers and negatives", () => {
    expect(heldApprovalCharge(text({ subtotal: "12.345", total: "12.345" }), NOW)).toBeNull();
    expect(heldApprovalCharge(text({ subtotal: "abc" }), NOW)).toBeNull();
    expect(heldApprovalCharge(text({ tip: "-1" }), NOW)).toBeNull();
  });
  it("a new receipt never accepts text money, even in recovery", () => {
    expect(offlineCharge(text(), NOW)).toBeNull();
    expect(offlineCharge(text(), NOW, true)).toBeNull();
  });
});

it("N4: keeps preparation notes and component extras without adding flattened extras again", () => {
  const extra = { id: "cheese", name: "Cheese", emoji: "", price: 10 };
  const [line] = offlineLines([{ itemId: "combo", comboId: "combo", qty: 1, notes: "No peanuts",
    extras: [extra], components: [{ itemId: "burger", qty: 1, extras: [extra] }] }]);
  expect(line.notes).toBe("No peanuts");
  expect(line.components?.[0].extras).toEqual([extra]);
  expect(line.extras).toEqual([extra]);
  expect(offlineLines([{ itemId: "x", qty: 1, notes: "x".repeat(1000) }])[0].notes?.length).toBeLessThanOrEqual(500);
});

describe("the tip ceiling is the till's (security sweep 2026-11-24)", () => {
  const sale = (tip: number) => ({ at: new Date().toISOString(), subtotal: 100, serviceFee: 10, tip, discount: 0, total: 110 + tip });
  it("takes a tip up to the discounted subtotal, offline or approved", () => {
    expect(offlineCharge(sale(100))?.tip).toBe(100);
    expect(heldApprovalCharge(sale(100))?.tip).toBe(100);
  });
  it("refuses a tip above it, even with a manager's approval", () => {
    // MX$100 of food, MX$150 tip: total MX$260 passed the old "tip <= total" check.
    expect(offlineCharge(sale(150))).toBeNull();
    expect(heldApprovalCharge(sale(150))).toBeNull();
  });
});

it("retains all 21 combo components and flattened extras for held approval", async () => {
  const { stockDemand } = await import("@/lib/stock");
  const components = Array.from({ length: 21 }, (_, i) => ({ itemId: `dish-${i}`, qty: i === 0 ? 100 : 1 }));
  const extras = Array.from({ length: 21 }, (_, i) => ({ id: `extra-${i}`, price: 5 }));
  const lines = offlineLines([{ itemId: "combo", comboId: "combo", qty: 2, components, extras }]);
  const stock = stockDemand(lines);
  expect(stock).toHaveLength(42);
  expect(stock).toContainEqual({ itemId: "dish-0", qty: 200 });
  expect(stock).toContainEqual({ itemId: "dish-20", qty: 2 });
  expect(stock).toContainEqual({ itemId: "extra-20", qty: 2 });
});
