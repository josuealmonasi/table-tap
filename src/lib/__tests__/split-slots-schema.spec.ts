import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

// The SQL half of split by people, model 2 (contract:
// tabletap-release/loop/dialogue/split-slots-contract.md). Every function was
// replayed on dev Postgres in rolled-back transactions; these pin the rules.
const sql = readFileSync("supabase/schema.sql", "utf8");
const drop = readFileSync("supabase/drop.sql", "utf8");
// The ticket-choice overload delegates to this retained slot writer. Its
// transaction boundary is pinned separately in review2-money-schema.spec.ts.
const body = (name: string) => [...sql.matchAll(/create or replace function public\.(\w+)\([\s\S]*?\$\$;/g)]
  .filter(m => m[1] === name && !m[0].split("returns")[0].includes("p_skip_ticket_email")).at(-1)?.[0] ?? "";

const SERVER_ONLY = [
  "start_bill_split_v2(uuid, uuid, uuid, uuid, int, int, text, uuid, int)",
  "resize_bill_split_v2(uuid, uuid, int, text, int)",
  "cancel_bill_split_v2(uuid, uuid, int, text)",
  "reserve_split_slots_v1(uuid, uuid, int, uuid, int[], uuid)",
  "release_split_slots_v1(uuid, uuid)",
  "collect_split_slots_v1(uuid, uuid, int, int[], int, text, int, text, text, text)",
  "settle_split_slots_v1(uuid, uuid, text, int)",
];

it("every slot writer takes the money lock first and is callable by the server only", () => {
  for (const fn of SERVER_ONLY) {
    const name = fn.split("(")[0];
    expect(body(name), name).toMatch(/^[\s\S]*?begin[\s\S]*?perform public\.lock_restaurant_money\(p_restaurant\);/);
    expect(sql, name).toContain(`revoke all on function public.${fn} from public, anon, authenticated;`);
    expect(sql, name).toContain(`grant execute on function public.${fn} to service_role;`);
    expect(drop, name).toContain(`drop function if exists public.${fn};`);
  }
});

it("slots exist at once, add up to the frozen debt, and the fee is capped at 5% of the food", () => {
  const start = body("start_bill_split_v2");
  expect(start).toContain("public.split_cents(v_debt.debt_cents, p_shares, s)");
  expect(start).toContain("v_fee := least(p_flat_fee_cents, floor(v_debt.food_cents * 0.05)::int);");
  expect(start).toContain("if v_debt.debt_cents <> p_expected_cents then");
});

it("both split locks save a nullable, nonnegative food-only tip base for the frozen orders", () => {
  expect(sql).toMatch(/alter table bill_splits add column if not exists food_tip_principal numeric\s+check \(food_tip_principal is null or food_tip_principal >= 0\);/);
  expect(body("join_bill_split_v2")).toMatch(/update bill_splits set status = 'locked',[\s\S]*?food_tip_principal = public\.split_food_tip_principal\(p_restaurant, v_order_ids\),\s+order_ids = v_order_ids/);
  expect(body("start_bill_split_v2")).toMatch(/insert into bill_splits \([\s\S]*?order_ids, food_principal, food_tip_principal,[\s\S]*?v_debt\.order_ids, v_debt\.food_cents \/ 100\.0,\s+public\.split_food_tip_principal\(p_restaurant, v_debt\.order_ids\)/);
  const principal = body("split_food_tip_principal");
  expect(principal).toContain("public.retained_order_coverage(p_restaurant, o.id)");
  expect(principal).toContain("where o.restaurant_id = p_restaurant and o.id = any(p_orders)");
});

it("N freezes at the first attempt; a stale revision changes nothing", () => {
  for (const name of ["resize_bill_split_v2", "cancel_bill_split_v2"]) {
    expect(body(name), name).toContain("v_split.first_payment_attempt_at is not null");
    expect(body(name), name).toContain("if v_split.revision <> p_revision then");
  }
  expect(body("reserve_split_slots_v1")).toContain("first_payment_attempt_at = coalesce(first_payment_attempt_at, now())");
});

it("a slot is never paid twice nor freed after it was paid", () => {
  expect(body("reserve_split_slots_v1")).toContain("'outcome', 'taken'");
  expect(body("collect_split_slots_v1")).toContain("'outcome', 'reserved'");
  expect(body("release_split_slots_v1")).toContain("and reserved_checkout_id = p_checkout and payment_id is null");
  // A late card payment for slots no longer its own is owed back.
  expect(body("settle_split_slots_v1")).toContain("insert into refunds_due");
  // The other collections refuse instead of cancelling a split with money in it.
  for (const name of ["collect_table_reviewed_v1", "collect_on_sitting_v2"]) {
    expect(body(name), name).toContain("(s.payment_id is not null or s.reserved_checkout_id is not null)");
  }
});

it("money is allocated at once, and the close never invents a pay method", () => {
  expect(body("collect_split_slots_v1")).toContain("perform public.allocate_receipt(v_payment);");
  expect(body("settle_split_slots_v1")).toContain("perform public.allocate_receipt(v_payment);");
  expect(body("close_divided_bill_v3")).toContain("pay_method = case when cardinality(v_methods) = 1 then v_methods[1] end");
  expect(sql).toContain("create trigger guard_split_checkout_slot before update on bill_split_checkout_slots");
});

it("split audit #1: no discount or write-off lowers orders a live split has frozen, and settlement never raises on them", () => {
  for (const name of ["apply_bill_discount_v2", "approve_discount_request_v3", "write_off_orders", "approve_write_off_request_v2"]) {
    expect(body(name), name).toMatch(/b\.status = 'locked'\s+and b\.order_ids && /);
  }
  // A charge the frozen orders can no longer take is owed back, recorded.
  expect(body("settle_split_slots_v1")).toContain("or round(v_left * 100) < v_amount or exists");
});

it("split audit #3: retiring a refused attempt frees its slots, coupon and fee in one transaction", () => {
  const retire = body("retire_split_attempt_v1");
  expect(retire).toContain("perform public.lock_restaurant_money(p_restaurant);");
  expect(retire).toContain("and reserved_checkout_id = p_checkout and payment_id is null");
  expect(retire).toContain("perform public.finish_diner_checkout(p_checkout, false);");
  expect(sql).toContain("revoke all on function public.retire_split_attempt_v1(uuid, uuid) from public, anon, authenticated;");
  expect(drop).toContain("drop function if exists public.retire_split_attempt_v1(uuid, uuid);");
});

const firstFunction = (name: string) => sql.slice(sql.indexOf(`create or replace function public.${name}(`)).split(/\n\$\$;|\nend \$\$;|\nend; \$\$;/)[0];

it("a split share's page opens only while the split is locked and its orders unsettled, after the orders are locked", () => {
  const open = firstFunction("diner_checkout_open");
  const lock = open.indexOf("perform 1 from orders where id = any(v_new.order_ids) order by id for update;");
  const guard = open.indexOf("and restaurant_id = v_new.restaurant_id and status = 'locked'");
  expect(lock).toBeGreaterThan(-1);
  expect(guard).toBeGreaterThan(lock);
  expect(open).toContain("if exists (select 1 from orders where id = any(v_new.order_ids) and (paid or written_off)) then");
});
