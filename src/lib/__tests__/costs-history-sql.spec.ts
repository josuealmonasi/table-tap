import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const schema = readFileSync("supabase/schema.sql", "utf8");
// Later collection overloads are outside this ingredient migration.
const start = schema.indexOf("-- S18:");
const sql = schema.slice(start, schema.indexOf("-- S20:", start));
const drop = readFileSync("supabase/drop.sql", "utf8");
const fn = (name: string) => {
  const start = sql.indexOf(`create or replace function public.${name}(`);
  expect(start, name).toBeGreaterThan(-1);
  return sql.slice(start, sql.indexOf("$$;", start));
};

describe("S18 ingredient SQL contracts", () => {
  it("freezes sale components, quantities, choices and extras in one snapshot query", () => {
    const snapshot = fn("sale_ingredient_usage");
    for (const key of ["components", "mods", "qty", "extras", "mod_label", "mod_option"]) expect(snapshot).toContain(key);
    expect(snapshot).toContain("r.restaurant_id = p_restaurant");
    expect(snapshot).toContain("-sum(r.quantity * d.quantity)");
    expect(fn("waste_ingredient_usage")).toContain("m->>'type' = 'single'");
    expect(fn("waste_ingredient_usage")).toContain("i.restaurant_id = p_restaurant");
    const writer = fn("track_ingredient_movement_v2");
    expect(writer).toContain("v_usage := v_previous.usage");
    expect(writer).toContain("if v_usage is null or v_changed then");
    expect(writer).toContain("new.items is distinct from old.items");
  });

  it("serializes every source's insert, update and delete, including status changes", () => {
    for (const table of ["orders", "waste_entries", "ingredient_purchases"]) {
      expect(sql).toContain(`after insert or update or delete on ${table} for each row execute function public.track_ingredient_movement_v2()`);
    }
    const writer = fn("track_ingredient_movement_v2");
    expect(writer.indexOf("lock_ingredient_movements")).toBeLessThan(writer.indexOf("insert into ingredient_movements"));
    expect(writer).toContain("'received', 'preparing', 'ready', 'completed'");
    expect(writer).toContain("-value::numeric");
    expect(writer).toContain("having sum(quantity) <> 0");
  });

  it("takes no lock for an update that moves no ingredient", () => {
    // Paid flags and kitchen steps between counted statuses must not queue
    // behind a count or deadlock a payment that writes two orders.
    const writer = fn("track_ingredient_movement_v2");
    const lock = writer.indexOf("perform public.lock_ingredient_movements");
    expect(writer.indexOf("is not distinct from (old.status in")).toBeGreaterThan(-1);
    expect(writer.indexOf("is not distinct from (old.status in")).toBeLessThan(lock);
    expect(writer.lastIndexOf("if not v_changed then return null; end if;")).toBeLessThan(lock);
  });

  it("records the expected figure and serial cutoff inside the count insert, including old callers", () => {
    const count = fn("cutoff_ingredient_count");
    expect(count.indexOf("lock_ingredient_movements")).toBeLessThan(count.indexOf("select * into v_last"));
    expect(count).toContain("nextval('public.ingredient_movements_id_seq')");
    expect(count).toContain("coalesce(count_position, id) > v_last.movement_cutoff");
    expect(count).toContain("created_at > v_last.created_at");
    expect(count).toContain("into new.expected");
    expect(sql).toContain("before insert on ingredient_counts");
    const purchase = fn("record_purchase");
    expect(purchase.indexOf("lock_ingredient_movements")).toBeLessThan(purchase.indexOf("for update"));
    const rpc = fn("record_ingredient_counts");
    expect(rpc).toContain("i.restaurant_id = p_restaurant");
    expect(rpc).toContain("i.archived_at is null");
    expect(rpc).toContain("returning ingredient_id, counted, expected");
  });

  it("backfills only new snapshots and leaves existing count boundaries intact", () => {
    expect(sql).toContain("lock table orders, waste_entries, ingredient_purchases, ingredient_counts in share row exclusive mode");
    expect(sql.match(/on conflict do nothing returning \*/g)).toHaveLength(3);
    expect(sql).toContain("add column if not exists movement_cutoff bigint");
    expect(sql).not.toContain("update ingredient_counts");
    // Not a transaction of its own: a begin/commit inside schema.sql split
    // db:create's single run. The release delta wraps it in one.
    expect(sql).not.toMatch(/^(begin|commit);$/m);
  });

  it("seeds recipes before orders freeze them, and preserves historical demo count dates", () => {
    const demo = readFileSync("scripts/mock-data.mjs", "utf8");
    const costs = readFileSync("scripts/mock-costs.mjs", "utf8");
    expect(demo.indexOf("await seedCosts(pg, rid)")).toBeLessThan(demo.indexOf('await bulkInsert(pg, "orders"'));
    expect(costs).toContain("movement_cutoff = null");
  });

  it("keeps the new books server-only and resettable without dropping deployed signatures", () => {
    for (const table of ["ingredient_consumption", "ingredient_movements"]) {
      expect(sql).toContain(`alter table ${table} enable row level security`);
      expect(drop).toContain(`drop table if exists ${table} cascade`);
    }
    expect(sql).toContain("revoke all on ingredient_consumption, ingredient_movements from public, authenticated");
    for (const table of ["ingredient_consumption", "ingredient_movements"]) expect(sql).toContain(`revoke all on ${table} from anon`);
    for (const name of ["sale_ingredient_usage", "waste_ingredient_usage", "track_ingredient_movement", "cutoff_ingredient_count", "record_ingredient_counts", "lock_ingredient_movements"]) {
      expect(fn(name)).toContain("set search_path = public");
      expect(sql).toMatch(new RegExp(`revoke all on function public\\.${name}\\([^;]+from public, anon, authenticated`));
      expect(drop).toContain(`drop function if exists public.${name}(`);
    }
    expect(sql).not.toContain("drop function");
  });
});

const latestFunction = (name: string) => schema.slice(schema.lastIndexOf(`create or replace function public.${name}(`)).split("$$;")[0];


it("compares a purchase's original packs, ingredient and total before returning its id", () => {
  const body = latestFunction("record_purchase_once");
  expect(body).toContain("p.request_packs");
  expect(body).toContain("p.ingredient_id");
  expect(body).toContain("p.total");
  expect(body).toContain("errcode = 'PT409'");
  expect(body.indexOf("errcode = 'PT409'")).toBeLessThan(body.indexOf("return p.id"));
  const writer = latestFunction("record_purchase_once_v2");
  expect(writer).toContain("v_previous is null");
  expect(writer.indexOf("record_purchase_once(p_restaurant")).toBeLessThan(writer.indexOf("insert into user_logs"));
  expect(writer).toContain("insert into user_logs");
  expect(schema).toContain("revoke all on function public.record_purchase_once_v2(uuid, uuid, numeric, numeric, text, uuid) from public, anon, authenticated;");
  expect(readFileSync("supabase/drop.sql", "utf8")).toContain("drop function if exists public.record_purchase_once_v2(uuid, uuid, numeric, numeric, text, uuid);");
});

it("all ingredient RPC writes acquire movement lock before row locks and foreign keys", () => {
  for (const name of ["record_waste_v2", "record_waste_once_v2", "record_purchase", "record_purchase_once", "record_ingredient_counts", "record_ingredient_counts_once"]) {
    const body = latestFunction(name);
    const lock = body.indexOf("perform public.lock_ingredient_movements");
    expect(lock, name).toBeGreaterThan(-1);
    for (const token of ["from ingredients", "insert into waste_entries", "insert into ingredient_purchases", "insert into ingredient_counts"]) {
      if (body.includes(token)) expect(lock, `${name}: ${token}`).toBeLessThan(body.indexOf(token));
    }
  }
});

it("rows saved before the request was saved still replay", () => {
  // Purchases without packs match on ingredient and money; account sales
  // without a scope match on their account. Refused, the clients in
  // production forgot the reference and recorded MX$100 twice.
  const purchase = latestFunction("record_purchase_once");
  expect(purchase).toContain("p.request_packs is not null and p.request_packs is distinct from p_packs");
  expect(purchase).not.toMatch(/\(p\.ingredient_id, p\.request_packs, p\.total\) is distinct from/);
  const account = latestFunction("ring_pos_account_v2");
  expect(account).toContain("o.request_scope is not null and o.request_scope is distinct from p_order->>'request_scope'");
  expect(account).not.toMatch(/or o\.request_scope is distinct from p_order->>'request_scope'\n/);
});

it.each(["record_waste_once_v2", "record_ingredient_counts_once"])("%s refuses a changed saved request", name => {
  const body = latestFunction(name);
  expect(body).toContain("errcode = 'PT409'");
  expect(body).toContain("is distinct from");
});

const retrySchema = schema.split("-- S20:")[1].split("-- ── Split by people, model 2")[0];
const retryFunction = (name: string) => retrySchema.match(new RegExp(`create or replace function public\\.${name}\\([\\s\\S]*?\\$\\$;`))?.[0] ?? "";

it("ingredient retries keep the movement-first lock order and return before any new baseline or price", () => {
  for (const [name, write] of [["record_purchase_once", "insert into ingredient_purchases"], ["record_waste_once_v2", "insert into waste_entries"], ["record_ingredient_counts_once", "insert into ingredient_counts"]]) {
    const sql = retryFunction(name);
    expect(sql.indexOf("lock_ingredient_movements")).toBeLessThan(sql.indexOf(write));
    expect(sql.indexOf("if found then return") >= 0 || sql.indexOf("if v_results is not null then return") >= 0).toBe(true);
    expect(sql).toContain("on conflict");
  }
  expect(retryFunction("record_purchase_once").indexOf("lock_ingredient_movements")).toBeLessThan(retryFunction("record_purchase_once").indexOf("for update"));
  const waste = retryFunction("record_waste_once_v2");
  expect(waste.indexOf("lock_ingredient_movements")).toBeLessThan(waste.indexOf("select name into v_name from ingredients"));
  expect(retryFunction("record_ingredient_counts_once")).toContain("'movement_cutoff', movement_cutoff");
});
