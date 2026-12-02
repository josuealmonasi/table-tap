import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { PRODUCT_ONLY_REASONS, WASTE_REASONS } from "@/lib/costs/usage";

const schema = readFileSync("supabase/schema.sql", "utf8");
const body = (name: string) => schema.split(`create or replace function public.${name}(`).at(-1)!.split("$$;")[0];

it("keeps a deleted dish's waste entry, product identity and ingredient movement", () => {
  const waste = schema.split("create table if not exists waste_entries (")[1].split("\n);")[0];
  expect(waste).toMatch(/item_id\s+uuid,/);
  expect(waste).toContain("check ((ingredient_id is null) <> (item_id is null))");
  expect(schema).toContain("alter table waste_entries drop constraint if exists waste_entries_item_id_fkey;");
  expect(schema).not.toMatch(/alter table (?:public\.)?waste_entries[^;]*foreign key\s*\(item_id\)/i);
});

it("records a returned plate as a loss without consuming it again (sweep 7, finding 1)", () => {
  expect(WASTE_REASONS).toContain("returned");
  expect(PRODUCT_ONLY_REASONS).toEqual(["returned"]);
  expect(schema).toContain("check (reason in ('spoiled', 'unsold', 'mistake', 'staff', 'returned') and (reason <> 'returned' or item_id is not null))");
  expect(body("track_ingredient_movement_v2")).toContain("elsif v_kind = 'waste' and v_row->>'reason' = 'returned' then v_usage := '{}'::jsonb;");
  for (const writer of ["record_waste_v2", "record_waste_once_v2"]) {
    expect(body(writer), writer).toContain("if v_stock is not null and p_reason <> 'returned' then");
  }
});

it("dates a correction to waste or a purchase with the record it corrects (sweep 7, finding 2)", () => {
  expect(body("track_ingredient_movement_v2")).toContain(
    "when tg_op = 'INSERT' or v_kind <> 'sale' then (v_row->>'created_at')::timestamptz else clock_timestamp() end");
});

it("holds a recipe's ingredients against an archive while it is saved (sweep 7, finding 7)", () => {
  const save = body("replace_recipe");
  expect(save.indexOf("for share")).toBeGreaterThan(0);
  expect(save.indexOf("for share")).toBeLessThan(save.indexOf("i.archived_at is null"));
});

it("keeps a derived pack price to six places (sweep 7, finding 8)", () => {
  expect(schema).not.toContain("round(p_total / p_packs, 2)");
  expect(schema.match(/round\(p_total \/ p_packs, 6\)/g)?.length).toBe(3);
});

it("takes a wasted plate's ingredients from the choices it was made with (sweep 7, finding 6)", () => {
  expect(schema).toContain("alter table waste_entries add column if not exists choices jsonb;");
  for (const writer of ["record_waste_v2", "record_waste_once_v2"]) expect(body(writer), writer).toContain("case when p_item is not null then p_choices end");
  expect(body("waste_ingredient_usage_v2")).toContain("'mods', coalesce(p_choices->'mods', '{}'), 'extras', coalesce(p_choices->'extras', '[]')");
  expect(body("track_ingredient_movement_v2")).toContain("waste_ingredient_usage_v2(v_restaurant,");
});

it("freezes each sale's line costs and currency, which the history reads (sweep 7, finding 3)", () => {
  expect(schema).toContain("alter table ingredient_consumption add column if not exists line_costs jsonb;");
  expect(body("sale_line_costs")).toContain("public.sale_ingredient_usage(p_restaurant, jsonb_build_array(line.value))");
  // Every dish in the line needs a recipe, combo parts and extras included, or the line is unknown.
  expect(body("sale_line_costs")).toContain("where not exists (select 1 from recipe_lines r where r.restaurant_id = p_restaurant and r.item_id::text = part.id)");
  const track = body("track_ingredient_movement_v2");
  expect(track).toContain("public.sale_line_costs(v_restaurant, v_row->'items')");
  // A cancellation keeps the costs the sale was valued at.
  expect(track).toContain("line_costs = coalesce(excluded.line_costs, ingredient_consumption.line_costs)");
});

it("places served offline usage behind the first physical count since the confirmed sale", () => {
  const position = body("offline_ingredient_position_v1");
  expect(position).toContain("c.ingredient_id = p_ingredient");
  expect(position).toContain("c.created_at > p_sale_at");
  expect(position).toContain("order by c.movement_cutoff limit 1");
  const track = body("track_ingredient_movement_v2");
  expect(track).toContain("v_offline_at is not null and v_row->>'status' = 'completed'");
  expect(track).toContain("public.offline_ingredient_position_v1(v_restaurant, key::uuid, v_offline_at)");
  expect(track).toContain("when v_offline_at is not null then clock_timestamp()");
});

it("uses the dish count generation returned by the lock that protects the offline deduction", () => {
  const stock = body("take_offline_stock_v1");
  expect(stock).toMatch(/locked as materialized \([\s\S]*m.stock_epoch_at > p_at[\s\S]*for update of m/);
  expect(stock).toContain("where counted is not true and qty > 0");
  expect(stock).toContain("public.take_stock_floor(p_restaurant, v_demand)");
});

it("binds only interrupted orders to a reservation for the exact counted quantity taken", () => {
  const stock = body("take_offline_stock_v1");
  expect(stock).toContain("least(m.stock, w.qty) as qty");
  expect(stock).toContain("'qty', qty, 'epoch', epoch");
  expect(stock).toMatch(/if p_preparation_pending then\s+insert into stock_reservations/);
  const ring = body("ring_offline_ticket_v1");
  expect(ring).toContain("case when p_preparation_pending then p_ref end");
  expect(ring).toContain("case when p_preparation_pending then 'received' else 'completed' end");
  expect(body("order_stock_reservation")).toContain("release_stock_reservation(new.restaurant_id, new.stock_reservation_id)");
});

it("checks the counted dish when inserting waste, before any legacy or current writer deducts portions", () => {
  expect(schema).toContain("create trigger guard_waste_stock before insert on waste_entries");
  expect(body("guard_waste_stock_v1")).toContain("id = new.item_id for update;");
  expect(body("assert_waste_stock_v1")).toContain("ceil(p_quantity) > p_stock");
  for (const writer of ["record_waste_v2", "record_waste_once_v2", "record_waste_v3"]) {
    const sql = body(writer);
    expect(sql.indexOf("insert into waste_entries"), writer).toBeGreaterThan(0);
    expect(sql.indexOf("insert into waste_entries"), writer).toBeLessThan(sql.indexOf("update menu_items"));
  }
});

it("keeps offline ingredient valuation unknown without a trusted sale-time valuation", () => {
  const track = body("track_ingredient_movement_v2");
  expect(track).toContain("if v_offline_at is not null and v_row->>'status' = 'pending_payment' then return null;");
  expect(track).toContain("case when v_offline_at is null then public.sale_line_costs");
  expect(track).toContain("jsonb_agg(null::numeric)");
});

it("replays a waste reference by modifier selections and extra IDs, independent of current price", () => {
  const keys = body("waste_choice_keys_v1");
  expect(keys).toContain("jsonb_agg(distinct selected order by selected)");
  expect(keys).toContain("lower(extra->>'id')");
  expect(keys).not.toContain("price");
  const write = body("record_waste_v3");
  expect(write).toContain("coalesce(w.request_choices, public.waste_choice_keys_v1(w.choices))");
  expect(write.indexOf("return w.id")).toBeLessThan(write.indexOf("public.costs_write_currency_v1"));
});

it("restamps an equal-amount purchase in the new currency and records the new price history", () => {
  expect(body("record_purchase_v3")).toContain("set currency = v_currency, updated_by = p_actor");
  expect(body("stamp_ingredient_currency_v1")).toContain("new.currency is distinct from old.currency and current_setting('tabletap.purchase_currency'");
  expect(body("record_ingredient_price")).toContain("new.currency is distinct from old.currency");
});

it.each(["record_purchase_v3", "record_waste_v3", "record_ingredient_counts_v2"])(
  "locks the restaurant plan for new writes through %s and preserves saved retries",
  name => {
    const guard = body("costs_write_currency_v1");
    expect(guard).toContain("id = p_restaurant for share");
    expect(guard).toContain("r.plan_status = 'locked'");
    expect(guard).toContain("public.effective_restaurant_plan(p_restaurant)");
    const write = body(name);
    expect(write.indexOf("request_ref = p_ref")).toBeGreaterThan(0);
    expect(write.indexOf("request_ref = p_ref")).toBeLessThan(write.indexOf("public.costs_write_currency_v1"));
  },
);

it("prices waste and saves physical usage from a single recipe snapshot", () => {
  const waste = body("record_waste_v3");
  expect(waste).toContain("with snapshot as materialized");
  expect(waste).toContain("from jsonb_each_text(usage)");
  expect(waste).toContain("i.currency = v_currency");
  expect(waste).toContain("into v_usage, v_cost from snapshot");
  expect(waste).toContain("else v_usage end");
  expect(body("track_ingredient_movement_v2")).toContain("v_usage := case when tg_op = 'INSERT' then v_row->'ingredient_usage' end;");
});
