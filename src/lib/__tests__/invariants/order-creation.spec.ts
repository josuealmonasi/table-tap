import { describe, expect, it } from "vitest";
import { schema, sources, read } from "./helpers";
import {
  apiRoutes, dynamicOrderWrites, importClosure, orderCreatingSql, orderWriterFiles, runtimeImports, sqlBody, sqlFunctions,
} from "./order-inventory";
import { GUARD, GUARD_PROBES, INTAKE, OPENS, ORDER_PATHS, ORDER_SQL, PRECONDITIONS } from "./order-paths";
import { ORDER_CHANNELS } from "@/lib/order-channels";

/**
 * Every order-creating route and RPC is on the list in `order-paths.ts`; every
 * file that writes an order is reached only through `guardOrder`; the guard
 * still implements each precondition; and every channel decides all of them
 * in `ORDER_CHANNELS`. To add a path: add it there with its channel, and add a
 * line to docs/regressions.md ("One guard for every new order").
 */
const fns = sqlFunctions();
const creating = orderCreatingSql(fns);
const writers = orderWriterFiles(creating.keys());
const closures = new Map(apiRoutes().map(route => [route, importClosure(route)]));
const routesThatCreate = [...closures].filter(([, c]) => [...writers.keys()].some(w => c.has(w))).map(([r]) => r).sort();

describe("order creation inventory", () => {
  it("finds the order-creating SQL functions, and every one is listed", () => {
    expect(creating.size, "the SQL scan found nothing: the parser is broken").toBeGreaterThan(5);
    expect([...creating.keys()].sort(),
      "a SQL function that creates orders is not in ORDER_SQL — list it and decide its preconditions").toEqual(Object.keys(ORDER_SQL).sort());
    expect(dynamicOrderWrites(fns), "dynamic SQL writing orders cannot be followed by this scan").toEqual([]);
  });

  it("finds every source file that creates an order, and every one belongs to a listed path", () => {
    const listed = new Set(ORDER_PATHS.flatMap(p => p.writes));
    expect([...writers.keys()].sort(), "a file creates orders but no listed path owns it").toEqual([...listed].sort());
  });

  it("lists every API route that reaches an order writer, with exactly the writers it reaches", () => {
    expect(routesThatCreate.length).toBeGreaterThan(2);
    expect(routesThatCreate, "a NEW route creates orders: add it to ORDER_PATHS and decide its preconditions")
      .toEqual([...new Set(ORDER_PATHS.map(p => p.route))].sort());
    for (const route of routesThatCreate) {
      const reached = [...writers.keys()].filter(w => closures.get(route)!.has(w)).sort();
      const owned = [...new Set(ORDER_PATHS.filter(p => p.route === route).flatMap(p => p.writes))].sort();
      expect(reached, `${route} reaches order writers its listed paths do not name`).toEqual(owned);
    }
  });

  it("names each listed RPC in the path's own writer files", () => {
    for (const path of ORDER_PATHS) {
      for (const rpc of path.rpcs) {
        expect(ORDER_SQL[rpc], `${path.id}: ${rpc} is not an entry RPC`).toBe("entry");
        expect(path.writes.some(f => writers.get(f)?.includes(rpc)), `${path.id}: no writer names ${rpc}`).toBe(true);
      }
    }
  });

  it("calls entry functions from src, internal ones only from other listed functions, legacy ones from nothing", () => {
    const named = new Set([...writers.values()].flat());
    const calledBy = (name: string) => Object.keys(ORDER_SQL)
      .filter(other => other !== name && new RegExp(`\\b${name}\\s*\\(`).test(sqlBody(other, fns)));
    for (const [name, kind] of Object.entries(ORDER_SQL)) {
      if (kind === "entry") expect(named.has(name), `${name} is listed as entry but nothing in src calls it`).toBe(true);
      else expect(named.has(name), `${name} is ${kind} but src calls it directly: make it an entry with a path`).toBe(false);
      if (kind === "internal") expect(calledBy(name).length, `${name} is internal but no listed function calls it`).toBeGreaterThan(0);
      if (kind === "legacy") expect(calledBy(name), `${name} is legacy but is called: it is internal now`).toEqual([]);
    }
  });

  it("never lets a browser call an order-creating function directly, skipping every route check", () => {
    for (const name of Object.keys(ORDER_SQL)) {
      expect(new RegExp(`revoke all on function public\\.${name}\\([^)]*\\)\\s+from public,\\s*anon,\\s*authenticated`).test(schema),
        `${name} is not revoked from browsers`).toBe(true);
      expect(new RegExp(`grant execute on function public\\.${name}\\([^)]*\\)\\s+to[^;]*\\b(anon|authenticated|public)\\b`).test(schema),
        `${name} is granted to a browser role`).toBe(false);
    }
  });
});

describe("every new order goes through one guard", () => {
  const steps = (file: string) => [...read(file).matchAll(/\bguard\.(access|method|state|lines|intake|prices)\(/g)].map(m => m[1]);
  const importersOf = (file: string) => sources.filter(f => f !== file && runtimeImports(f).includes(file));

  it("decides every precondition on every channel, with a reason for each exemption", () => {
    for (const [channel, policy] of Object.entries(ORDER_CHANNELS)) {
      expect(Object.keys(policy.rules).sort(), channel).toEqual([...PRECONDITIONS].sort());
      for (const [key, rule] of Object.entries(policy.rules)) {
        if ("exempt" in rule) expect(rule.exempt.length, `${channel}/${key}: say why`).toBeGreaterThan(10);
        if ("by" in rule) for (const step of rule.by) expect(policy.steps, `${channel}/${key}: ${step} is not one of its steps`).toContain(step);
      }
    }
    expect(Object.keys(ORDER_CHANNELS).sort()).toEqual([...new Set(ORDER_PATHS.map(p => p.channel))].sort());
  });

  it("calls guardOrder in every file that writes an order, or in every file that calls one that does", () => {
    for (const writer of writers.keys()) {
      if (/\bguardOrder\(/.test(read(writer))) continue;
      const callers = importersOf(writer);
      expect(callers.length, `${writer} writes orders, calls no guardOrder and nothing imports it`).toBeGreaterThan(0);
      for (const caller of callers) {
        expect(/\bguardOrder\(/.test(read(caller)), `${caller} reaches the order writer ${writer} without guardOrder`).toBe(true);
      }
    }
  });

  it("opens each path's own channel and walks every one of its steps", () => {
    for (const path of ORDER_PATHS) {
      const policy = ORDER_CHANNELS[path.channel];
      const closure = closures.get(path.route)!;
      for (const file of path.guardedIn) expect(closure.has(file), `${path.route} does not reach ${file}`).toBe(true);
      expect(path.guardedIn.some(f => OPENS[path.channel].test(read(f))), `${path.id}: no file opens the ${path.channel} guard`).toBe(true);
      const walked = new Set(path.guardedIn.flatMap(steps));
      for (const step of policy.steps) expect(walked.has(step), `${path.id}: ${step} is never called`).toBe(true);
    }
  });

  it("rings nothing on a channel that only queues", () => {
    expect(ORDER_CHANNELS.upload.rings).toBe(false);
    expect(read(INTAKE)).toMatch(/if \(guard\.rings && !queued/);
    expect(read("src/app/api/pos/upload/route.ts")).toMatch(/receiveOffline\(actor, body, true\)/);
  });

  it("rings an offline receipt without a manager only after the intake step", () => {
    // ringOffline opens its own guard; the offline channel's intake (plan,
    // suspension) ran in receiveOffline, so nothing else may ring one directly.
    const callers = sources.filter(f => /\bringOffline\(/.test(read(f)) && f !== "src/lib/pos-offline.ts");
    expect(callers.sort()).toEqual(["src/app/api/pos/recover/route.ts", INTAKE]);
    expect(read("src/app/api/pos/recover/route.ts")).toMatch(/ringOffline\([^)]*\{\s*reason:/);
  });

  for (const [key, probes] of Object.entries(GUARD_PROBES)) {
    it(`the guard enforces ${key}`, () => {
      expect(probes.filter(p => !p.test()).map(p => p.what), `${GUARD} lost a ${key} check`).toEqual([]);
    });
  }

  for (const path of ORDER_PATHS) {
    for (const key of PRECONDITIONS) {
      const rule = ORDER_CHANNELS[path.channel].rules[key];
      if (!("sql" in rule)) continue;
      it(`${path.id}: ${key} is held by ${rule.sql}`, () => {
        const probes = path.sql[key] ?? [];
        expect(probes.length, `${path.id}/${key}: the channel leaves it to SQL but the path has no probes`).toBeGreaterThan(0);
        expect(probes.filter(p => !p.test()).map(p => p.what), `${path.route} lost its ${key}`).toEqual([]);
      });
    }
  }

  it("probes read real files: every route in the list exists and is scanned", () => {
    for (const path of ORDER_PATHS) {
      expect(sources.includes(path.route), path.route).toBe(true);
      expect(read(path.route).length).toBeGreaterThan(0);
    }
  });

  it("checks locked item availability before reserving and validates the quote at acceptance", () => {
    const quote = read("src/lib/checkout/orderable-now.ts");
    expect(quote.indexOf("order_catalog_revisions(revision)")).toBeGreaterThan(-1);
    expect(quote.indexOf("order_catalog_revisions(revision)")).toBeLessThan(quote.indexOf('.from("menus")'));
    expect(schema).toMatch(/create constraint trigger order_catalog_edit after insert or update or delete on promotions/);
    const check = sqlBody("check_online_order_catalog_v1", fns);
    expect(check).toMatch(/pg_advisory_xact_lock_shared[\s\S]*p_revision is distinct from/);
    expect(check).toMatch(/clock_timestamp\(\)[\s\S]*m.active is not true[\s\S]*order_menu_hours_v1/);
    const stock = sqlBody("online_stock_shortfall_v1", fns);
    expect(stock).toMatch(/order by i.id for update of i[\s\S]*where i.available is not true/);
    for (const [writer, write] of [
      ["create_online_order_intent_v1", "public.create_diner_order_intent_v1("],
      ["create_online_order_intent_v2", "public.create_diner_order_intent_v2("],
      ["create_diner_card_order_v1", "public.reserve_stock("],
      ["create_pay_now_order_v1", "public.reserve_stock("],
      ["create_pickup_order_v2", "public.reserve_stock("],
      ["ring_pos_sale_v4", "public.ring_pos_sale_v3("],
      ["ring_pos_account_v4", "public.ring_pos_account_v3("],
    ]) {
      const body = sqlBody(writer, fns);
      const availability = body.indexOf("public.online_stock_shortfall_v1(");
      const acceptance = body.indexOf("public.check_online_order_catalog_v1(");
      expect(availability, writer).toBeGreaterThan(-1);
      expect(availability, writer).toBeLessThan(body.indexOf(write));
      expect(acceptance, writer).toBeGreaterThan(body.indexOf(write));
    }
  });
});

describe("a till sale locks the restaurant row before any dish", () => {
  // 2026-12-02 review: a counter sale locked its dishes, then the suspension
  // trigger (#779) took the restaurant row; save_promotion_v1 holds that row
  // FOR NO KEY UPDATE and then wants the same dishes. Two orders of the same
  // two locks deadlock (40P01). Every till entry takes the row first.
  const TILL_CHANNELS = new Set(["till", "offline", "upload", "recover"]);
  const tillEntries = [...new Set(ORDER_PATHS.filter(p => TILL_CHANNELS.has(p.channel)).flatMap(p => p.rpcs))];

  it("takes restaurants FOR SHARE right after the money lock, before any other call", () => {
    expect(tillEntries.sort()).toEqual(["record_offline_sale_v5", "ring_pos_account_v5", "ring_pos_saldo_sale_v1",
      "ring_pos_sale_v5"]);
    for (const name of tillEntries) {
      const body = sqlBody(name, fns);
      const money = body.indexOf("perform public.lock_restaurant_money(p_restaurant);");
      const row = body.search(/perform 1 from (restaurants where id|public\.restaurants r where r\.id) = p_restaurant for share;/);
      const firstCall = body.slice(money + 1).search(/public\.(?!lock_restaurant_money\()\w+\(/) + money + 1;
      expect(money, `${name} lost the money lock`).toBeGreaterThan(-1);
      expect(row, `${name} takes the restaurant row after the money lock`).toBeGreaterThan(money);
      expect(row, `${name} calls into stock work before locking the restaurant row`).toBeLessThan(firstCall);
    }
  });

  it("re-locks in the same mode in the suspension trigger, and promotion saves take the row before dishes", () => {
    expect(sqlBody("guard_pos_order_during_suspension_v1", fns)).toMatch(/from public\.restaurants\s+where id = new\.restaurant_id for share/);
    const promotion = sqlBody("save_promotion_v3", fns);
    expect(promotion.indexOf("from restaurants where id = p_restaurant for no key update"))
      .toBeLessThan(promotion.indexOf("perform 1 from menu_items"));
  });

  it("serializes a menu cascade with the till before deleting the menu", () => {
    expect(read("src/hooks/menu-editor/menus.ts")).toContain('supabase.rpc("delete_menu_v2", { p_restaurant: restaurantId, p_menu: id })');
    expect(sqlBody("delete_menu_v2", fns)).toMatch(/if not public\.has_role\(p_restaurant, array\['manager'\]\) then return; end if;\s+perform public\.lock_restaurant_money\(p_restaurant\);\s+return query select \* from public\.delete_menu_v1\(p_restaurant, p_menu\);/);
    const body = sqlBody("delete_menu_v1", fns);
    expect(body).toMatch(/from restaurants r\s+where r.id = p_restaurant and public.has_role\(r.id, array\['manager'\]\)\s+for no key update;[\s\S]*delete from menus m\s+where m.id = p_menu and m.restaurant_id = p_restaurant\s+and public.has_role\(m.restaurant_id, array\['manager'\]\)/);
    for (const name of ["delete_menu_v1", "delete_menu_v2"]) {
      expect(schema).toContain(`revoke all on function public.${name}(uuid, uuid) from public, anon, authenticated, service_role;`);
    }
    // Only v2 is callable; v1 called directly would skip the money lock.
    expect(schema).toContain("grant execute on function public.delete_menu_v2(uuid, uuid) to authenticated;");
    expect(schema).not.toContain("grant execute on function public.delete_menu_v1(uuid, uuid) to");
  });

  it("serializes single and bulk dish deletion with combo saves and order writers", () => {
    expect(read("src/hooks/menu-editor/products.ts")).toContain('supabase.rpc("delete_menu_items_v1", { p_restaurant: restaurantId, p_items: [id] })');
    expect(read("src/hooks/menu-editor/addons.ts")).toContain('supabase.rpc("delete_menu_items_v1", { p_restaurant: restaurantId, p_items: ids }');
    const body = sqlBody("delete_menu_items_v1", fns);
    expect(body).toMatch(/if not public\.has_role\(p_restaurant, array\['manager'\]\) then return; end if;\s+perform public\.lock_restaurant_money\(p_restaurant\);\s+perform 1 from public\.restaurants where id = p_restaurant for no key update;/);
    expect(body).toMatch(/for no key update;\s+return query delete from public\.menu_items i\s+where i.restaurant_id = p_restaurant and i.id = any\(p_items\)\s+and public\.has_role\(i.restaurant_id, array\['manager'\]\)\s+returning i.id;/);
    expect(schema).toContain("revoke all on function public.delete_menu_items_v1(uuid, uuid[]) from public, anon, authenticated, service_role;");
    expect(schema).toContain("grant execute on function public.delete_menu_items_v1(uuid, uuid[]) to authenticated;");
  });

  it("takes the restaurant money lock before stock recovery can lock reservations or dishes", () => {
    expect(read("src/lib/recovery/stock.ts")).toContain('db.rpc("recover_stock_reservations_v2", { p_restaurant: item.restaurant_id })');
    expect(sqlBody("recover_stock_reservations_v2", fns)).toMatch(
      /begin\s+if p_restaurant is null then return 0; end if;\s+perform public\.lock_restaurant_money\(p_restaurant\);\s+return public\.recover_stock_reservations\(p_restaurant\);/,
    );
    expect(sqlBody("recover_stock_reservations", fns)).toMatch(
      /r\.restaurant_id = p_restaurant[\s\S]*for update of r skip locked[\s\S]*if not exists \(select 1 from orders where stock_reservation_id = v_res\.id\) then\s+perform release_stock_reservation\(v_res\.restaurant_id, v_res\.id\);/,
    );
    expect(schema).toContain("revoke all on function public.recover_stock_reservations_v2(uuid) from public, anon, authenticated, service_role;");
    expect(schema).toContain("grant execute on function public.recover_stock_reservations_v2(uuid) to service_role;");
  });

  it("locks promotion dishes in id order before the promotion, as dish deletion does", () => {
    expect(read("src/lib/promotion-save.ts")).toContain('db.rpc("save_promotion_v3"');
    const promotion = sqlBody("save_promotion_v3", fns);
    expect(promotion).toMatch(/perform 1 from menu_items where restaurant_id = p_restaurant[\s\S]*order by id for share;[\s\S]*from promotions where id = p_id and restaurant_id = p_restaurant for update;/);
    expect(schema).toMatch(/before delete on menu_items\s+for each row execute function public.pause_changed_combos_v1/);
    expect(sqlBody("pause_changed_combos_v1", fns)).toContain("update promotions");
  });
});
