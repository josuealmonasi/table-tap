import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { intervalPrice } from "@/lib/plan-interval";

// The prices live in one table that every screen reads. The spec is the only
// other place that writes them down, so it is held to the same numbers.
const sql = readFileSync("supabase/schema.sql", "utf8");
const spec = readFileSync("docs/SPEC.md", "utf8");
const last = (re: RegExp): number => Number([...sql.matchAll(re)].at(-1)?.[1]);

it("lists the same prices in the spec as the database sets", () => {
  const month = [
    last(/'caja', 1, (\d+), \d+,/g),
    last(/monthly_price = (\d+),[^;]*where plan = 'servicio'/g),
    last(/monthly_price = (\d+),[^;]*where plan = 'casa'/g),
  ];
  const row = (prices: number[]) => prices.map(n => `MX$${n.toLocaleString("en-US")}`).join(" | ");
  expect(spec).toContain(`| Month | free | ${row(month)} |`);
  expect(spec).toContain(`| Year (ten months) | — | ${row(month.map(p => intervalPrice(p, "year")))} |`);
});
