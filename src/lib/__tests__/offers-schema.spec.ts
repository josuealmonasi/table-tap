import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
const sql = readFileSync("supabase/schema.sql", "utf8");
const fn = (name: string) => sql.match(new RegExp(`create or replace function public\\.${name}\\([^]*?\\$\\$;`, "i"))?.[0] ?? "";
it("J2 replaces a scoped promotion and all its components without catching failed writes", () => {
  const body = fn("save_promotion_v3");
  expect(body).toContain("restaurant_id = p_restaurant");
  expect(body).toContain("delete from promotion_items");
  expect(body).toContain("insert into promotion_items");
  expect(body).toContain("for update");
  expect(body).not.toMatch(/exception when/i);
});
it("J16 protects both offers and their components against direct frozen writes", () => {
  for (const table of ["promotions", "promotion_items", "coupons"]) {
    expect(sql).toMatch(new RegExp(`before insert or update or delete on ${table}[^]*?enforce_offer_write`, "i"));
  }
  expect(fn("enforce_offer_write")).toContain("to_jsonb(new) - 'active'");
  expect(fn("enforce_offer_write")).toContain("tt_plan_frozen");
});
it("J14 copies every menu setting and link, starts hidden, and publishes last", () => {
  const body = fn("duplicate_menu_v1");
  for (const field of ["schedule", "station", "price", "discount_pct", "dietary", "skips_kitchen", "modifiers", "image_url"]) {
    expect(body).toContain(field);
  }
  expect(body).toContain("false, v_source.schedule");
  expect(body.indexOf("update menus set active")).toBeGreaterThan(body.indexOf("insert into item_addons"));
  expect(body).toContain("stock, stock_auto_off");
  expect(body).toContain("null, false");
  expect(body).not.toMatch(/exception when/i);
});
it("new RPCs are private to the server and have reset parity", () => {
  const drop = readFileSync("supabase/drop.sql", "utf8");
  for (const name of ["save_promotion_v1", "save_promotion_v3", "duplicate_menu_v1", "enforce_offer_write"]) {
    expect(sql).toMatch(new RegExp(`revoke all on function public\\.${name}[^;]*from public, anon, authenticated`));
    expect(drop).toContain(`public.${name}(`);
  }
});

it("a dish deletion pauses linked combos and a reviewed save is required before resume", () => {
  expect(sql).toMatch(/create trigger pause_changed_combos before delete on menu_items/);
  expect(fn("pause_changed_combos_v1")).toMatch(/set active = false, combo_needs_review = true[\s\S]*p.kind = 'combo'[\s\S]*i.item_id = old.id/);
  expect(sql).toMatch(/promotions_combo_review_required check \(not \(active and combo_needs_review\)\)/);
  expect(fn("guard_combo_review_v1")).toMatch(/old.combo_needs_review and not new.combo_needs_review and auth.uid\(\) is not null/);
  expect(fn("save_promotion_v3")).toMatch(/jsonb_array_length\(p_items\) < 2[\s\S]*insert into promotion_items[\s\S]*set combo_needs_review = false/);
});

it("promotion database checks reject sub-cent prices, missing tiers and buy-N-pay-zero", () => {
  expect(sql).toMatch(/promotions_combo_whole_cents check \([\s\S]*combo_price > 0[\s\S]*combo_price = trunc\(combo_price, 2\)/);
  expect(sql).toMatch(/promotions_bogo_paid_quantity check \([\s\S]*pay_qty >= 1 and pay_qty < buy_qty/);
  expect(sql).toContain("promotions_tier_whole_cents check (kind <> 'tiered' or public.tiers_sound_v2(tiers))");
  expect(fn("tiers_sound_v2")).toMatch(/jsonb_array_length\(p_tiers\) not between 1 and 20[\s\S]*price'\)::numeric <= 0[\s\S]*price'\)::numeric <> trunc/);
});

const latestFunction = (name: string) => sql.slice(sql.lastIndexOf(`create or replace function public.${name}(`)).split("$$;")[0];

it("tiers_sound refuses zero prices in the database CHECK too", () => {
  expect(latestFunction("tiers_sound")).toContain("(t->>'price')::numeric <= 0");
  expect(sql).toContain("check (public.tiers_sound(tiers))");
});

it("add-on and promotion links are public only through a visible parent", () => {
  expect(sql).toContain(`on item_addons for select using (exists (select 1 from menu_items mi where mi.id = product_id));`);
  expect(sql).toContain(`on promotion_items for select using (exists (select 1 from promotions p where p.id = promotion_id));`);
  expect(sql).not.toMatch(/on (item_addons|promotion_items) for select using \(true\)/);
});
