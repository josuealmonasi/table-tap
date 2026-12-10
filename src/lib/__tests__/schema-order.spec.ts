import { describe, expect, it } from "vitest";
import fs from "node:fs";
import { readFileSync } from "node:fs";

/**
 * `schema.sql` has to build an empty database, top to bottom.
 *
 * Run against a database that already has everything, a statement about a
 * table or function that is only created further down succeeds — the thing it
 * names already exists from last time. Run against nothing, the whole script
 * fails on it. Two did exactly that for two weeks: a revoke on `plan_limits`
 * four hundred lines above the table, and a revoke on `enforce_plan_limit()`
 * above the function. Nothing noticed until a reset dropped every table and
 * then could not build them again.
 *
 * `drop … if exists` is allowed anywhere: it is written for the case where
 * the thing is not there.
 */
const code = fs.readFileSync("supabase/schema.sql", "utf8").replace(/--[^\n]*/g, "");
const lineOf = (at: number) => code.slice(0, at).split("\n").length;

function firstAt(pattern: RegExp): number {
  const m = pattern.exec(code);
  return m ? m.index : -1;
}

describe("the schema builds from nothing", () => {
  it("creates every table before anything names it", () => {
    const tables = [...new Set([...code.matchAll(/create table if not exists ([a-z_]+)/g)].map(m => m[1]))];
    const early: string[] = [];
    for (const t of tables) {
      const born = firstAt(new RegExp(`create table if not exists ${t}\\b`));
      const uses = new RegExp(
        `(?:alter table|(?:grant|revoke)[^;]*?\\son|create policy[^;]*?\\son|create (?:unique )?index[^;]*?\\son|create trigger[^;]*?\\son)\\s+(?:public\\.)?${t}\\b`,
        "gi",
      );
      for (const m of code.matchAll(uses)) {
        if (m.index! < born) early.push(`line ${lineOf(m.index!)}: ${t} — "${m[0].slice(0, 50)}…"`);
      }
    }
    expect(early, `named before it is created:\n${early.join("\n")}`).toEqual([]);
  });

  it("defines every function before a trigger or grant names it", () => {
    const fns = [...new Set([...code.matchAll(/create or replace function public\.([a-z_]+)/g)].map(m => m[1]))];
    const early: string[] = [];
    for (const f of fns) {
      const born = firstAt(new RegExp(`create or replace function public\\.${f}\\b`));
      const uses = new RegExp(`(?:execute function|(?:grant|revoke)[^;]*?\\son function)\\s+public\\.${f}\\b`, "gi");
      for (const m of code.matchAll(uses)) {
        if (m.index! < born) early.push(`line ${lineOf(m.index!)}: ${f}()`);
      }
    }
    expect(early, `named before it is defined:\n${early.join("\n")}`).toEqual([]);
  }, 30000);
});

const retrySchema = readFileSync("supabase/schema.sql", "utf8").split("-- S20:")[1].split("-- ── Split by people, model 2")[0];
const drop = readFileSync("supabase/drop.sql", "utf8");
const retryFunction = (name: string) => retrySchema.match(new RegExp(`create or replace function public\\.${name}\\([\\s\\S]*?\\$\\$;`))?.[0] ?? "";

it("the transaction checks the saved order before stock or a coupon, and rolls back competing claims", () => {
  const sql = retryFunction("create_order_intent");
  expect(sql.indexOf("lock_restaurant_money")).toBeLessThan(sql.indexOf("order_intent_result"));
  expect(sql.indexOf("order_intent_result")).toBeLessThan(sql.indexOf("public.reserve_stock"));
  expect(sql.indexOf("order_intent_result")).toBeLessThan(sql.indexOf("public.redeem_coupon"));
  expect(sql).toContain("on conflict (restaurant_id, request_ref) where request_ref is not null do nothing");
  expect(sql).toContain("when sqlstate 'PT021' then return public.order_intent_result");
  expect(sql).toContain("insert into coupon_redemptions");
  expect(retryFunction("order_intent_result")).toContain("o.request_scope is distinct from p_scope");
});

it("all new helpers stay service-only, resettable, and all new references leave legacy rows nullable", () => {
  for (const name of ["order_intent_result", "create_order_intent", "create_cash_withdrawal_once", "record_purchase_once", "record_waste_once", "record_ingredient_counts_once", "close_cash_shift_once"]) {
    expect(retryFunction(name)).toContain("security definer set search_path = public");
    expect(retrySchema).toMatch(new RegExp(`revoke all on function public\\.${name}\\([^;]+from public, anon, authenticated`));
    expect(retrySchema).toMatch(new RegExp(`grant execute on function public\\.${name}\\([^;]+to service_role`));
    expect(drop).toContain(`drop function if exists public.${name}(`);
  }
  expect(retrySchema).not.toContain("drop function"); expect(retrySchema).not.toContain("not null default");
  expect(retrySchema.match(/create unique index/g)).toHaveLength(6);
});
