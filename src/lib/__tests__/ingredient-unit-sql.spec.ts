import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const schema = readFileSync("supabase/schema.sql", "utf8");
const start = schema.indexOf("create or replace function public.change_ingredient_unit_v1(");
const sql = schema.slice(start, schema.indexOf("$$;", start));
const refusal = "raise exception 'ingredient_unit_locked' using errcode = 'PT409'";
const signature = "public.change_ingredient_unit_v1(uuid, uuid, text, numeric, numeric)";

it.each(["recipe_lines", "ingredient_counts", "ingredient_movements", "ingredient_purchases", "waste_entries"])(
  "checks %s after locking the ingredient and refuses before updating it",
  table => {
    const check = `exists (select 1 from public.${table} where restaurant_id = p_restaurant and ingredient_id = p_ingredient)`;
    const guarded = sql.slice(sql.indexOf("for update;"), sql.indexOf(refusal));
    expect(guarded).toContain(check);
    expect(sql.indexOf(refusal)).toBeLessThan(sql.indexOf("update public.ingredients"));
  },
);

it("allows the unused path to update the unit and pack and correct the sole creation price", () => {
  expect(sql).toContain("previous_cost is null");
  expect(sql).toContain(`id is distinct from v_creation)\n  then\n    ${refusal}`);
  expect(sql).toContain("set unit = p_unit, pack_size = p_pack_size, pack_price = p_pack_price");
  expect(sql).toContain("delete from public.ingredient_prices");
  expect(sql).toContain("set previous_cost = null, unit_cost = v_ingredient.unit_cost, currency = v_ingredient.currency");
  expect(sql).toContain("and id <> v_creation");
});

it("checks managers and plan before locking and keeps RPC execution available only to authenticated", () => {
  expect(sql).toContain("security definer set search_path = ''");
  expect(sql).toContain("public.has_role(p_restaurant, array['manager'])");
  expect(sql).toContain("perform public.costs_write_currency_v1(p_restaurant)");
  expect(sql.indexOf("lock_ingredient_movements")).toBeLessThan(sql.indexOf("for update;"));
  expect(schema).toContain(`revoke all on function ${signature} from public, anon, authenticated, service_role;`);
  expect(schema).toContain(`grant execute on function ${signature} to authenticated;`);
  expect(readFileSync("supabase/drop.sql", "utf8")).toContain(`drop function if exists ${signature};`);
});
