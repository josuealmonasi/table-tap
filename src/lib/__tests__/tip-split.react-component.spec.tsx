import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { messagesFor, translate } from "@/lib/i18n";
import { splitTips, tipDates, tipSharesOf, unitsFrom, type TipGroup, type TipPeriod } from "@/lib/tip-split";

const es = (key: string, vars?: Record<string, string | number>): string => translate(messagesFor("es"), key, vars);
vi.mock("@/lib/i18n/context", () => ({ useT: () => es, useLocale: () => ({ locale: "es" }) }));
vi.mock("@/hooks/useSettings", () => ({ useSettings: () => ({ save: vi.fn(), saving: false }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
beforeEach(() => { vi.stubGlobal("React", React); });

describe("sharing tips", () => {
  // The same cases scripts/sql-contracts/tip-split.mjs asks of the database.
  it("gives the figures the database will save", () => {
    expect(splitTips(10000, [100, 100, 100])).toEqual([3334, 3333, 3333]);
    expect(splitTips(10000, [800, 450, 25])).toEqual([6275, 3529, 196]);
  });

  it("always adds up to the tips, whatever the hours", () => {
    for (let n = 1; n <= 400; n++) {
      const units = Array.from({ length: 1 + (n % 9) }, (_, i) => 1 + ((n * 37 + i * 101) % 1200));
      const cents = 1 + n * 7919;
      const parts = splitTips(cents, units);
      expect(parts.reduce((a, b) => a + b, 0)).toBe(cents);
      parts.forEach((p, i) => expect(Math.abs(p - (cents * units[i]) / units.reduce((a, b) => a + b, 0))).toBeLessThan(1));
    }
  });

  it("reads hours and refuses none", () => {
    expect(unitsFrom(7.5)).toBe(750);
    expect(unitsFrom(0)).toBeNull();
    expect(unitsFrom(null)).toBeNull();
    expect(unitsFrom(1001)).toBeNull();
  });

  it("refuses a request that names somebody twice, nobody, or no hours", () => {
    const id = "3c680135-a5b7-4fd1-b0f6-5d8f85cffe0a";
    expect(tipSharesOf([{ userId: id, units: 100 }, { name: " Luis ", units: 50 }])).toEqual([{ user_id: id, units: 100 }, { name: "Luis", units: 50 }]);
    for (const bad of [null, [], [{ userId: id, units: 100 }, { userId: id.toUpperCase(), units: 100 }], [{ name: " ", units: 1 }],
      [{ userId: "x", units: 1 }], [{ name: "Ana", units: 0 }], [{ name: "Ana", units: 1.5 }], [{ name: "Ana" }], [null]]) {
      expect(tipSharesOf(bad)).toBeNull();
    }
  });
});

const shift = (over: Partial<TipGroup> = {}): TipGroup => ({
  id: "s1", shiftIds: ["s1"], period: "shift", current: false, openedAt: "2026-12-26T16:00:00Z", closedAt: "2026-12-27T02:00:00Z", split: null,
  pool: { currency: "MXN", cashCents: 6000, cardCents: 4000, beforeCents: 0, poolCents: 10000 }, ...over,
});
const split = { id: "t1", basis: "equal" as const, poolCents: 10000, createdBy: "gerente@example.test", createdAt: "2026-12-27T03:00:00Z",
  shares: [{ userId: null, name: "Ana", units: 100, amountCents: 10000 }] };
const card = async (groups: TipGroup[]): Promise<string> => {
  const { default: TipSplitCard } = await import("@/components/dashboard/tips/TipSplitCard.react-component");
  return renderToStaticMarkup(<TipSplitCard groups={groups} period="shift" people={[]} timeZone="America/Mexico_City" restaurantName="Café" />);
};

it("asks for a shift to be shared, once, and again when its tips moved", async () => {
  const waiting = await card([shift()]);
  expect(waiting).toContain(es("tips.waiting"));
  expect(waiting).toContain(`>${es("tips.split")}<`);
  const done = await card([shift({ split })]);
  expect(done).not.toContain(es("tips.waiting"));
  expect(done).not.toContain(`>${es("tips.split")}<`);
  const moved = await card([shift({ split: { ...split, poolCents: 12000 } })]);
  expect(moved).toContain(es("tips.again"));
  expect(moved).toContain("120.00");
});

it("names the dates a split covers, in the restaurant's own time", () => {
  // Two in the morning in UTC is still the evening before in Mexico City.
  const of = (period: TipPeriod, openedAt: string, closedAt: string): string => tipDates({ period, openedAt, closedAt }, "en-US", "America/Mexico_City");
  expect(of("shift", "2026-12-26T16:00:00Z", "2026-12-27T02:00:00Z")).toBe("Sat, Dec 26, 10:00 AM–08:00 PM");
  expect(of("day", "2026-12-26T16:00:00Z", "2026-12-27T08:00:00Z")).toBe("Sat, Dec 26");
  expect(of("week", "2026-12-21T16:00:00Z", "2026-12-27T02:00:00Z")).toBe("Mon, Dec 21 – Sat, Dec 26");
  expect(of("week", "2026-12-26T16:00:00Z", "2026-12-27T02:00:00Z")).toBe("Sat, Dec 26");
});

it("says how many shifts share a week, and that the week is not over", async () => {
  const week = await card([shift({ shiftIds: ["s1", "s2", "s3"], period: "week", current: true })]);
  expect(week).toContain(es("tips.shifts", { n: 3 }));
  expect(week).toContain(es("tips.current"));
  expect(await card([shift()])).not.toContain(es("tips.current"));
});
