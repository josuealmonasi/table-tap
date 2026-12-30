import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const sql = readFileSync("supabase/schema.sql", "utf8");
const drop = readFileSync("supabase/drop.sql", "utf8");
const body = sql.split("create or replace function public.admin_delete_restaurant(")[1]?.split("$$;")[0] ?? "";

it("checks this restaurant's completed, unpaid and unwritten-off non-account orders under the deletion locks", () => {
  const debt = /if exists \(select 1 from orders where restaurant_id = p_restaurant and account_id is null\s+and status = 'completed' and not paid and not written_off\) then\s+return jsonb_build_object\('outcome', 'ordersOwed'\)/;
  expect(body).toMatch(debt);
  expect(body.search(debt)).toBeGreaterThan(body.indexOf("for update"));
  expect(body.search(debt)).toBeLessThan(body.indexOf("if p_check_only"));
});

it("protects collectible non-account bills at both stages of restaurant closure", () => {
  const close = sql.split("create or replace function public.admin_close_restaurant_v2(")[1]?.split("$$;")[0] ?? "";
  expect(close).toMatch(/lock_restaurant_money\(p_restaurant\)[\s\S]+token = p_token[\s\S]+for update;[\s\S]+from public\.restaurants where id = p_restaurant for update;/);
  const debt = /from public\.orders where restaurant_id = p_restaurant and account_id is null\s+and not paid and not written_off and status not in \('cancelled', 'pending_payment'\)\) then\s+return jsonb_build_object\('outcome', 'ordersOwed'\)/;
  expect(close).toMatch(debt);
  expect(close.search(debt)).toBeGreaterThan(close.lastIndexOf("for update;"));
  for (const checkOnly of [true, false]) {
    const call = close.indexOf(`public.admin_delete_restaurant(p_restaurant, ${checkOnly})`);
    expect(call).toBeGreaterThan(close.search(debt));
  }
  const signature = "public.admin_close_restaurant_v2(uuid, uuid, boolean)";
  expect(sql).toContain(`revoke all on function ${signature} from public, anon, authenticated;`);
  expect(sql).toContain(`grant execute on function ${signature} to service_role;`);
  expect(drop).toContain(`drop function if exists ${signature};`);
});

it("saves final locked staff outside the cascade and hard-deletes only logins still orphaned at cleanup", () => {
  const capture = body.slice(body.indexOf("update restaurant_billing_operations set state"));
  expect(capture).toMatch(/'deleted_staff_ids'[\s\S]+s\.restaurant_id = p_restaurant and s\.role <> 'owner'/);
  expect(capture).toContain("not exists (select 1 from restaurants r where r.owner_id = s.user_id)");
  expect(capture).toMatch(/for update of s[\s\S]+delete from restaurants/);
  const cleanup = sql.split("create or replace function public.admin_cleanup_restaurant_logins_v1(")[1].split("$$;")[0];
  expect(cleanup).toMatch(/select state->'deleted_staff_ids'[\s\S]+token = p_token[\s\S]+if not found or exists/);
  expect(cleanup).toMatch(/from auth\.users[\s\S]+order by id for update;[\s\S]+delete from auth\.users u/);
  expect(cleanup).toContain("not exists (select 1 from public.restaurants r where r.owner_id = u.id)");
  expect(cleanup).toContain("not exists (select 1 from public.staff s where s.user_id = u.id)");
  expect(cleanup).toMatch(/delete from auth\.users[\s\S]+set state = \(state - 'staff_ids'\)/);
});

it("starts closing under the money lock and blocks inserts while letting retained offline receipts settle", () => {
  const close = sql.split("create or replace function public.admin_close_restaurant_v1(")[1].split("$$;")[0];
  expect(close).toMatch(/lock_restaurant_money\(p_restaurant\)[\s\S]+token = p_token[\s\S]+for update/);
  expect(close).toMatch(/admin_delete_restaurant\(p_restaurant, true\)[\s\S]+->>'outcome' = 'ready'[\s\S]+closing_at = coalesce\(closing_at, clock_timestamp\(\)\)/);
  expect(close).toMatch(/closing_at is null[\s\S]+admin_delete_restaurant\(p_restaurant, false\)/);
  const guard = sql.split("create or replace function public.guard_order_during_restaurant_closure(")[1].split("$$;")[0];
  expect(guard).toMatch(/closing_at[\s\S]+where id = new\.restaurant_id for key share/);
  expect(guard).toMatch(/current_setting\('tabletap\.offline_queue_writer', true\) = new\.pos_ref::text[\s\S]+q\.restaurant_id = new\.restaurant_id and q\.pos_ref = new\.pos_ref[\s\S]+q\.approved_at is null and q\.resolved_at is null/);
  expect(guard).toContain("errcode = 'PT423'");
  expect(sql).toContain("create trigger a_guard_order_during_restaurant_closure before insert on orders");
  for (const signature of ["admin_close_restaurant_v1(uuid, uuid, boolean)", "admin_cleanup_restaurant_logins_v1(uuid, uuid)"]) {
    expect(sql).toContain("revoke all on function public." + signature + " from public, anon, authenticated;");
    expect(sql).toContain("grant execute on function public." + signature + " to service_role;");
    expect(drop).toContain("drop function if exists public." + signature + ";");
  }
});

it("blocks only unresolved money and copies settled accounting before the cascade", () => {
  expect(body.indexOf("lock_restaurant_money(p_restaurant)")).toBeLessThan(body.indexOf("for update"));
  for (const table of ["refund_operations", "refunds_due", "refund_attempts", "refund_due_attempts",
    "diner_checkouts", "account_checkouts", "platform_fees"]) {
    const check = new RegExp(`exists \\(select 1 from ${table} where restaurant_id = p_restaurant`);
    expect(body).toMatch(check);
    expect(body.search(check)).toBeGreaterThan(body.indexOf("for update"));
    expect(body.search(check)).toBeLessThan(body.indexOf("insert into restaurant_accounting_records"));
  }
  expect(body).toContain("status <> 'succeeded'");
  expect(body).toContain("refunded_at is null");
  expect(body).toContain("provider_status is null or provider_status not in ('succeeded', 'failed', 'canceled')");
  expect(body).not.toContain("'outcome', 'accounting'");
  for (const table of ["orders", "payments", "payment_allocations", "refund_operations", "refund_allocations",
    "refund_attempts", "order_adjustments", "refunds_due", "refund_due_attempts", "platform_fees",
    "cash_shifts", "cash_movements", "terminal_deposits", "customer_accounts", "ingredient_purchases",
    "account_checkouts", "diner_checkouts", "table_sessions", "table_session_members", "user_logs"]) {
    expect(body).toContain(`'${table}'`);
  }
  const copy = body.indexOf("insert into restaurant_accounting_records");
  expect(copy).toBeGreaterThan(body.indexOf("if p_check_only is distinct from false then"));
  expect(copy).toBeLessThan(body.indexOf("delete from restaurants"));
  expect(body).toContain("to_jsonb(t)");
  expect(body).toContain("where restaurant_id = $1 for update");
  expect(body).not.toMatch(/exception when|on conflict.*do nothing/i);
  expect(sql).toContain("revoke all on function public.admin_delete_restaurant(uuid, boolean) from public, anon, authenticated;");
  expect(drop).toContain("drop function if exists public.admin_delete_restaurant(uuid, boolean);");
});
it("retains accounting outside the cascade with no client access, profile copy or reusable account code", () => {
  const table = sql.split("create table if not exists restaurant_accounting_records (")[1]?.split("\n);")[0] ?? "";
  expect(table).toContain("restaurant_id uuid not null");
  expect(table).toContain("primary key (restaurant_id, source_table, source_id)");
  expect(table).not.toMatch(/references|foreign key/i);
  expect(sql).toContain("alter table restaurant_accounting_records enable row level security;");
  expect(sql).toContain("revoke all on restaurant_accounting_records from anon;");
  expect(sql).toContain("revoke all on restaurant_accounting_records from public, authenticated, service_role;");
  expect(sql).toContain("grant select, delete on restaurant_accounting_records to service_role;");
  expect(body).toContain("array['email', 'code']");
  expect(body).not.toContain("'profiles'");
  expect(body).not.toContain("'staff'");
  expect(drop).toContain("drop table if exists restaurant_accounting_records cascade;");
});
it("keeps platform history outside deletion cascades and denies client access or mutation", () => {
  const table = sql.split("create table if not exists platform_admin_audit (")[1]?.split("\n);")[0] ?? "";
  expect(table).toContain("actor_id uuid not null");
  expect(table).not.toMatch(/references|foreign key/i);
  expect(sql).toContain("alter table platform_admin_audit enable row level security;");
  expect(sql).toContain("revoke all on platform_admin_audit from anon, authenticated, public, service_role;");
  expect(sql).toContain("grant select, insert on platform_admin_audit to service_role;");
  expect(sql).toContain("before update or delete or truncate\n  on platform_admin_audit for each statement");
  expect(sql).toContain("raise exception 'Platform admin audit is append-only'");
  expect(drop).toContain("drop table if exists platform_admin_audit cascade;");
});

/**
 * Every table `delete from restaurants` removes, directly or through another
 * cascading table. The delete archive was pinned against its own list, so ten
 * money tables cascaded away unarchived (review bg8). Now a new cascading table
 * fails here until it is archived or named below with the reason it is not books.
 */
function cascadingTables(schema: string): string[] {
  const edges: [string, string][] = [];
  const cascade = /references ([a-z_]+)\s*\([^)]*\)\s+on delete cascade/g;
  for (const m of schema.matchAll(/create table if not exists ([a-z_]+) \(([\s\S]*?)\n\);/g))
    for (const r of m[2].matchAll(cascade)) edges.push([m[1], r[1]]);
  for (const m of schema.matchAll(/alter table (?:if exists )?([a-z_]+)\s([^;]*?);/g))
    for (const r of m[2].matchAll(cascade)) edges.push([m[1], r[1]]);
  const reached = new Set(["restaurants"]);
  for (let grew = true; grew;) {
    grew = false;
    for (const [child, parent] of edges) if (reached.has(parent) && !reached.has(child)) { reached.add(child); grew = true; }
  }
  reached.delete("restaurants");
  return [...reached].sort();
}

const NOT_BOOKS: Record<string, string> = {
  menus: "the menu, not a record of money", categories: "the menu", menu_items: "the menu",
  item_addons: "the menu", dietary_tags: "the menu", icon_groups: "the menu", icon_group_items: "the menu",
  promotions: "an offer's terms; what it took off is on the orders", promotion_items: "an offer's terms",
  coupons: "a code's terms; each use is in coupon_redemptions", loyalty_programs: "the card's terms",
  loyalty_cards: "a diner's card; rewards given are in loyalty_redemptions", loyalty_visits: "stamps, no money",
  loyalty_adjustments: "stamps added or taken back by hand, no money",
  restaurant_tables: "the floor plan", staff: "logins, removed with the restaurant",
  dish_ratings: "diner opinions", notifications: "the bell", print_jobs: "printer queue",
  kitchen_tickets: "a projection of orders", kitchen_requests: "a projection of service requests",
  plan_price_notices: "notice delivery queue, not money collected or owed",
  service_requests: "calls for a waiter", ticket_email_outbox: "email delivery, holds diner addresses",
  stock_reservations: "in-flight stock holds", fee_reconcile_queue: "work queue; deletion waits for it to empty",
  unmatched_refund_notices: "work notice; settlement turns it into a fee_reconcile_queue row",
  saldo_charge_reads: "work queue; deletion waits for it to empty, and what it finds is in saldo_clawbacks",
  refund_due_reviews: "a flag for a person; the due and its coverage are the books",
  table_admission_codes: "one-time credentials for live sittings",
  order_catalog_revisions: "the current menu revision, generated by catalog edits",
  menu_stockouts: "when a menu item sold out, for the daily digest",
  ingredients: "inventory catalogue", ingredient_prices: "inventory catalogue", recipe_lines: "inventory catalogue",
  ingredient_counts: "stock counts", ingredient_movements: "stock movements", ingredient_consumption: "stock use",
  waste_entries: "stock written off, not money collected or owed",
  restaurant_admin_notes: "the platform team's support notes, not money collected or owed",
  digest_staff_stops: "mailbox opt-outs for the daily digest",
  weekly_report_preferences: "each person's own choice about the weekly email",
  weekly_reports: "email delivery state for the weekly report",
  daily_digest_batches: "email delivery state for the daily digest",
  stock_email_recipients: "inventory mail contact addresses deleted with the restaurant",
  stock_email_sends: "inventory mail delivery bookkeeping deleted with the restaurant",
  tip_splits: "how each shift's tips were shared; deleted with the restaurant",
  tip_split_shifts: "which shifts a split covers; deleted with it",
  tip_split_shares: "each person's part of a split; deleted with it",
  order_takers: "who rang each order, for the ticket; deleted with the restaurant",
  stock_email_deliveries: "accepted inventory mail addresses deleted with the restaurant",
  digest_recipients: "outside contact addresses for the daily digest; deleted with the restaurant (privacy notice)",
  cash_withdrawal_retired_refs: "retry references of removed withdrawals; the removal itself is in user_logs",
  cfdi_requests: "CFDI requests; the restaurant keeps the issued facturas in its own SAT records",
  cfdi_claims: "which orders a factura request covers, not money",
  cfdi_request_private: "a customer's fiscal identity, purged 90 days after resolution anyway",
  cfdi_files: "metadata of uploaded factura documents, not money",
  cfdi_events: "a factura request's history, deleted with the request",
  order_pickups: "a pickup's progress; its money is on the order and its payments",
  order_pickup_private: "who collects a pickup, purged 30 days after it is resolved anyway",
  restaurant_pickup_settings: "the order-ahead switch and preparation time, not money",
  pickup_ready_jobs: "whether a pickup's ready email went out; no contact, deleted with the pickup",
  wallet_passes: "a card's wallet pass token hash, deleted with the card",
  wallet_registrations: "iPhones registered for a pass's updates, deleted with the pass",
  restaurant_waitlist_settings: "the waitlist switch and its QR key, not money",
  waitlist_entries: "who waits for a table, purged twelve hours later anyway",
  saldo_settings: "the saldo switch and its caps, not money; who changed them is in saldo_audit",
};

it("bg8: archives every cascading table that is not named as outside the books", () => {
  const tables = cascadingTables(sql);
  expect(tables.length).toBeGreaterThan(50);
  for (const t of ["fee_returns", "refund_failures", "refund_due_coverage", "refund_fee_epochs", "coupon_redemptions",
    "write_off_requests", "bill_splits", "bill_split_slots", "bill_split_checkout_slots", "loyalty_redemptions"]) {
    expect(tables).toContain(t);
  }
  const missing = tables.filter(t => !NOT_BOOKS[t] && !body.includes(`'${t}'`));
  expect(missing, `cascading tables the delete never archives: ${missing.join(", ")}`).toEqual([]);
  const stale = Object.keys(NOT_BOOKS).filter(t => !tables.includes(t) || body.includes(`'${t}'`));
  expect(stale, `NOT_BOOKS entries that no longer apply: ${stale.join(", ")}`).toEqual([]);
  // Every archive runs before the cascade.
  const cascade = body.indexOf("delete from restaurants");
  for (const t of tables.filter(t => !NOT_BOOKS[t])) expect(body.indexOf(`'${t}'`)).toBeLessThan(cascade);
});

const latestFunction = (name: string) => sql.slice(sql.lastIndexOf(`create or replace function public.${name}(`)).split("$$;")[0];

it("keeps unapproved cash and unfinished fee shares before deletion, then archives approved receipts", () => {
  const body = latestFunction("admin_delete_restaurant");
  expect(body).toContain("from offline_sale_queue where restaurant_id = p_restaurant and approved_at is null");
  expect(body).toContain("'outcome', 'offlineSale'");
  expect(body).toContain("'outcome', 'refundFee'");
  expect(body).toContain("fee_reconciled_at is null");
  expect(body).toContain("f.refunded_cents <");
  expect(body).toContain("round(");
  expect(body).toContain("d.fee_request->>'amount'");
  expect(body).toContain("'offline_sale_queue', q.pos_ref, to_jsonb(q)");
  expect(body.indexOf("'outcome', 'refundFee'")).toBeLessThan(body.indexOf("if p_check_only"));
});

it("a saved provider fee request blocks deletion even beside a fee ledger row", () => {
  // A MX$100 charge refunded in full outside the app: MX$3 of fee to return,
  // a local share that rounds to zero, and a fee row with charge_cents > 0.
  const body = latestFunction("admin_delete_restaurant");
  expect(body).not.toContain("f.charge_cents > 0 or f.refunded_cents = f.cents");
  expect(body).toMatch(/coalesce\(\(d\.fee_request->>'amount'\)::numeric, 0\) > 0[\s\S]*and f\.refunded_cents = f\.cents\)/);
});

const firstFunction = (name: string) => sql.slice(sql.indexOf(`create or replace function public.${name}(`)).split(/\n\$\$;|\nend \$\$;|\nend; \$\$;/)[0];

it("a restaurant whose customers still owe on accounts is not deleted, and the admin is told why", () => {
  const del = firstFunction("admin_delete_restaurant");
  expect(del.indexOf("'accountsOwed'")).toBeGreaterThan(-1);
  expect(del.indexOf("'accountsOwed'")).toBeLessThan(del.indexOf("'ready'"));
  expect(readFileSync("src/app/api/admin/restaurants/route.ts", "utf8")).toContain('accountsOwed: "apiErr.restaurantDeleteAccountsOwed"');
});
