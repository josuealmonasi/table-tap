import { expect, it } from "vitest";
import { projectStock } from "../projection";

it("clamps days left to zero and keeps the negative count visible", () => {
  const [row] = projectStock([{ name: "Rice", unit: "g", onHand: -200, usedLast14Days: 1400 }], "2026-12-04");
  expect(row).toMatchObject({ daysLeft: 0, onHand: -200, buyBy: "2026-12-04" });
});

it("projects fourteen days of use, floors the purchase date and crosses calendar months", () => {
  const [row] = projectStock([{ name: "Rice", unit: "g", onHand: 9, usedLast14Days: 28 }], "2026-12-30");
  expect(row).toMatchObject({ avgDaily: 2, daysLeft: 4.5, buyBy: "2027-01-02", noRecentUse: false });
});

it("clamps to today and sorts the shortest supply first and unused stock last", () => {
  const rows = projectStock([
    { name: "Unused", onHand: 10, usedLast14Days: 0 },
    { name: "Unknown", onHand: null, usedLast14Days: 14 },
    { name: "Enough", onHand: 10, usedLast14Days: 14 },
    { name: "Short", onHand: 1, usedLast14Days: 28 },
  ].map(item => ({ ...item, unit: "g" })), "2026-12-04");
  expect(rows.map(row => row.name)).toEqual(["Short", "Enough", "Unknown", "Unused"]);
  expect(rows[0]).toMatchObject({ daysLeft: 0.5, buyBy: "2026-12-04" });
  expect(rows[2]).toMatchObject({ daysLeft: null, buyBy: null, noRecentUse: false });
  expect(rows[3]).toMatchObject({ avgDaily: 0, daysLeft: null, buyBy: null, noRecentUse: true });
});
