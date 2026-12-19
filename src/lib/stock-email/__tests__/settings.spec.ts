import { describe, expect, it } from "vitest";
import { parseStockEmail, withDefaults } from "../settings";

describe("stock email settings", () => {
  it("defaults only the omitted fields", () => {
    expect(withDefaults(parseStockEmail({ enabled: false })!)).toEqual({
      enabled: false, products: true, ingredients: true, scope: "low", hour: 7, days: [0, 1, 2, 3, 4, 5, 6],
    });
    const explicit = { enabled: true, products: false, ingredients: false, scope: "all", hour: 23, days: [0, 6, 6] };
    expect(withDefaults(parseStockEmail(explicit)!)).toEqual(explicit);
    expect(parseStockEmail({ enabled: true, hour: 0, days: [6] })).not.toBeNull();
  });

  it.each([
    null, [], 1, "yes", {}, { enabled: "true" },
    ...[
      { products: 1 }, { ingredients: null }, { scope: "some" }, { scope: null },
      { hour: 24 }, { hour: -1 }, { hour: 7.5 }, { hour: "7" },
      { days: [7] }, { days: [-1] }, { days: [0.5] }, { days: ["0"] },
      { days: [] }, { days: [0, 0, 0, 0, 0, 0, 0, 0] }, { days: 2 },
      { timezone: "UTC" },
    ].map(fields => ({ enabled: true, ...fields })),
  ].map(value => ({ value })))("rejects $value", ({ value }) => {
    expect(parseStockEmail(value)).toBeNull();
  });
});
