import { expect, it } from "vitest";
import { dueStockEmailDay } from "../schedule";
import { withDefaults } from "../settings";

it("uses the restaurant's hour and weekday, including a later retry on the same local day", () => {
  const settings = withDefaults({ enabled: true, hour: 17, days: [4] });
  const due = (iso: string) => dueStockEmailDay(settings, new Date(iso), "America/Tijuana");
  expect(due("2026-12-04T00:59:00Z")).toBeNull();
  expect(due("2026-12-04T01:00:00Z")).toBe("2026-12-03");
  expect(due("2026-12-04T03:00:00Z")).toBe("2026-12-03");
  expect(due("2026-12-05T01:00:00Z")).toBeNull();
});
