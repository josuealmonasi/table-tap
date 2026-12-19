import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

// sweep-bills 2: the payout and the held receipt land together, and the
// drawer is checked once, after both.
const sql = readFileSync("supabase/schema.sql", "utf8");
const fn = sql.split("create or replace function public.resolve_held_return_v1(").at(-1)!.split("$$;")[0]!;

it("locks, answers a replay, records the payout, resolves, then checks the drawer", () => {
  const at = (s: string): number => fn.indexOf(s);
  expect(at("lock_restaurant_money")).toBeGreaterThan(-1);
  expect(at("from held_sale_resolutions")).toBeGreaterThan(at("lock_restaurant_money"));
  expect(at("insert into cash_movements")).toBeGreaterThan(at("from held_sale_resolutions"));
  expect(at("'withdrawal', 'approved'")).toBeGreaterThan(at("insert into cash_movements"));
  // A matching withdrawal the form never listed stops it first (reviewbills2).
  expect(at("raise exception 'payout choice needed'")).toBeGreaterThan(at("from held_sale_resolutions"));
  expect(at("raise exception 'payout choice needed'")).toBeLessThan(at("insert into cash_movements"));
  const resolve = fn.lastIndexOf("public.resolve_held_sale(");
  expect(resolve).toBeGreaterThan(at("insert into cash_movements"));
  expect(at("check_cash_withdrawal_room(p_restaurant, s.id, 0, true)")).toBeGreaterThan(resolve);
});

it("foreign cash handed back records no payout", () => {
  const foreign = fn.slice(fn.indexOf("p_currency is distinct from s.currency"), fn.indexOf("insert into cash_movements"));
  expect(foreign).toContain("p_amount, p_currency, p_collected_at, null, null, null)");
});
