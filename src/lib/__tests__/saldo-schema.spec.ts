import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SALDO_REFUSALS } from "@/lib/saldo/refusal";
import { SALDO_PILOT_CAPS } from "@/lib/saldo/types";

// Saldo, PR 2 of 6: what the SQL promises and the places that must agree with
// it. The behaviour itself is proven against Postgres by `pnpm sql`
// (scripts/sql-contracts/saldo*.mjs); these keep the shape from drifting.
const schema = readFileSync("supabase/schema.sql", "utf8");
const drop = readFileSync("supabase/drop.sql", "utf8");
const section = schema.slice(schema.indexOf("-- Saldo, PR 2 of 6"));
const body = (name: string) => section.split(`create or replace function public.${name}(`)[1]?.split("$$;")[0] ?? "";

const SERVER_FUNCTIONS: [string, string][] = [
  ["saldo_available_v1", "uuid"],
  ["saldo_outstanding_v1", "uuid, uuid"],
  ["saldo_balance_report_v1", "uuid, timestamptz, timestamptz"],
  ["saldo_resolve_clawback_v1", "uuid, uuid, text, text, text, uuid"],
  ["saldo_retry_charge_read_v1", "uuid, uuid"],
  ["saldo_stuck_cases_v1", "int"],
  ["saldo_balance_v1", "uuid, uuid"],
  ["saldo_open_account_v1", "uuid, uuid"],
  ["saldo_accept_terms_v1", "uuid, uuid, text, text, text"],
  ["saldo_reserve_load_v1", "uuid, uuid, bigint, text, uuid, timestamptz, text"],
  ["saldo_post_load_v1", "uuid, uuid, text, text, text, text"],
  ["saldo_cancel_load_v1", "uuid, uuid, text"],
  ["saldo_post_bonus_v1", "uuid, uuid, bigint, text, text, text, text"],
  ["saldo_place_hold_v1", "uuid, uuid, text, bigint, timestamptz, text, text, text"],
  ["saldo_release_hold_v1", "uuid, uuid"],
  ["saldo_debit_v1", "uuid, uuid, text, bigint, uuid, text, text, text, text"],
  ["saldo_freeze_v1", "uuid, uuid, uuid, text, text"],
  ["saldo_sole_owner_v1", "uuid, uuid"],
  ["saldo_unfreeze_v1", "uuid, uuid, uuid, uuid, text, text"],
  ["saldo_reissue_card_v1", "uuid, uuid, uuid, uuid, text, text, text"],
  ["saldo_configure_v1", "uuid, uuid, boolean, jsonb, text"],
  // Loads (PR 3 of 6)
  ["saldo_open_online_load_v1", "uuid, uuid, uuid, text, bigint, boolean, jsonb, timestamptz, text"],
  ["saldo_bind_online_load_v1", "uuid, uuid, text"],
  ["saldo_credit_online_load_v1", "uuid, uuid, text, text, boolean, text, bigint, text"],
  ["saldo_expire_online_load_v1", "uuid, uuid, text, text, boolean, text"],
  ["saldo_till_load_v1", "uuid, uuid, text, bigint, text, uuid, text, text"],
  ["saldo_finish_refund_obligation_v1", "uuid, uuid, text, text, bigint"],
  ["saldo_fail_refund_obligation_v1", "uuid, uuid, text, text, boolean, bigint"],
  // Spending (PR 4 of 6)
  ["saldo_quote_till_v1", "uuid, uuid, text, uuid, text, uuid, bigint, bigint, bigint, text"],
  ["saldo_quote_bill_v1", "uuid, uuid, text, uuid, text, uuid, uuid[], bigint, bigint, text"],
  ["saldo_settle_quote_v1", "uuid, uuid, uuid, text, text, text, uuid, boolean"],
  ["saldo_cancel_quote_v1", "uuid, uuid, uuid"],
  ["ring_pos_saldo_sale_v1", "uuid, uuid, jsonb, uuid, uuid, text, text, text, text, jsonb, boolean, int, uuid, text"],
  ["saldo_pay_bill_v1", "uuid, uuid, text, uuid, uuid[], bigint, text"],
  // Refunding a top-up (PR 5b)
  ["saldo_refund_load_v1", "uuid, uuid, bigint, text, uuid, text"],
  ["saldo_settle_refund_v1", "uuid, uuid, uuid, text, text, uuid, text"],
  ["saldo_record_attempt_v1", "uuid, uuid, text, text, text, boolean, text, text, bigint"],
  ["saldo_count_attempt_failure_v1", "uuid, uuid, int, int"],
  // Disputes and dashboard refunds of a top-up (PR 5c)
  ["saldo_record_dashboard_refund_v1", "uuid, uuid, text, text, text, boolean, text, text, bigint, uuid"],
  ["saldo_queue_charge_read_v1", "text, boolean, text"],
  ["saldo_finish_charge_read_v1", "uuid, uuid, int"],
  ["saldo_count_charge_read_failure_v1", "uuid, uuid, int, int"],
  // A lost card, changed by two people
  ["saldo_request_card_change_v1", "uuid, uuid, uuid, text, uuid, text, text"],
  ["saldo_decide_card_request_v1", "uuid, uuid, uuid, boolean"],
];
const TABLES = ["saldo_settings", "saldo_accounts", "saldo_terms_acceptances", "saldo_load_reservations",
  "saldo_holds", "saldo_entries", "saldo_lots", "saldo_lot_draws", "saldo_audit", "saldo_fundings",
  "saldo_refund_obligations", "saldo_quotes", "saldo_lot_returns",
  "saldo_refunds", "saldo_refund_attempts", "saldo_refund_payouts", "saldo_clawbacks", "saldo_charge_reads", "saldo_card_requests"];

describe("saldo's SQL is server-only and torn down", () => {
  it("makes every primitive a definer with an empty search path, for the server only, dropped by drop.sql", () => {
    for (const [name, args] of SERVER_FUNCTIONS) {
      expect(body(name), name).toContain("security definer set search_path = ''");
      expect(section).toContain(`revoke all on function public.${name}(${args}) from public, anon, authenticated;`);
      expect(section).toContain(`grant execute on function public.${name}(${args}) to service_role;`);
      expect(drop).toContain(`drop function if exists public.${name}(${args});`);
    }
  });

  it("gives every helper no grant at all, and every function an empty search path", () => {
    const all = [...section.matchAll(/create or replace function public\.(saldo_\w+)\(/g)].map(m => m[1]);
    const served = new Set(SERVER_FUNCTIONS.map(([name]) => name));
    for (const name of all) {
      expect(body(name), name).toContain("set search_path = ''");
      if (!served.has(name)) expect(section, name).not.toMatch(new RegExp(`grant execute on function public\\.${name}\\(`));
      expect(drop, name).toMatch(new RegExp(`drop function if exists public\\.${name}\\(`));
    }
  });

  it("locks the restaurant's money before anything else in every writer", () => {
    for (const name of ["saldo_open_account_v1", "saldo_accept_terms_v1", "saldo_reserve_load_v1", "saldo_post_load_v1",
      "saldo_cancel_load_v1", "saldo_post_bonus_v1", "saldo_place_hold_v1", "saldo_release_hold_v1", "saldo_debit_v1",
      "saldo_set_frozen_v1", "saldo_reissue_card_v1", "saldo_configure_v1", "saldo_open_online_load_v1",
      "saldo_fail_refund_obligation_v1",
      "saldo_bind_online_load_v1", "saldo_credit_online_load_v1", "saldo_expire_online_load_v1", "saldo_till_load_v1",
      "saldo_finish_refund_obligation_v1", "saldo_quote_till_v1", "saldo_quote_bill_v1", "saldo_settle_quote_v1",
      "saldo_cancel_quote_v1", "ring_pos_saldo_sale_v1", "saldo_pay_bill_v1", "saldo_refund_load_v1",
      "saldo_settle_refund_v1", "saldo_record_attempt_v1", "saldo_record_dashboard_refund_v1", "saldo_finish_charge_read_v1",
      "saldo_resolve_clawback_v1", "saldo_retry_charge_read_v1", "saldo_request_card_change_v1", "saldo_decide_card_request_v1"]) {
      const fn = body(name);
      const lock = fn.indexOf("perform public.lock_restaurant_money(p_restaurant)");
      expect(lock, name).toBeGreaterThan(0);
      expect(fn.slice(0, lock), name).not.toMatch(/select \* into|insert into|update public/);
    }
  });

  it("revokes client access to every table, keeps RLS on, lets the server only read, and drops each one", () => {
    for (const table of TABLES) {
      expect(section).toContain(`alter table ${table} enable row level security;`);
      expect(section).toContain(`revoke all on ${table} from anon;`);
      expect(drop).toContain(`drop table if exists ${table} cascade;`);
    }
    expect(section).toContain("execute format('grant select on public.%I to service_role', t);");
    // The one write the server makes directly: the recovery job's failure count
    // on fundings and refund obligations, that column only (the guard freezes the rest).
    const recovery = ["saldo_fundings", "saldo_refund_obligations"]
      .map(table => `grant update (recovery_failures) on public.${table} to service_role;`);
    for (const grant of recovery) expect(section).toContain(grant);
    const others = recovery.reduce((text, grant) => text.split(grant).join(""), section);
    expect(others).not.toMatch(/grant (insert|update|delete)[^;]* on (public\.)?saldo_/);
  });

  it("makes the journal, lots, draws, audit and terms immutable, and archives them on deletion", () => {
    expect(section).toMatch(/array\['saldo_entries', 'saldo_lots', 'saldo_lot_draws', 'saldo_audit', 'saldo_terms_acceptances'\]/);
    const deletion = schema.split("create or replace function public.admin_delete_restaurant(")[1].split("$$;")[0];
    for (const table of TABLES.filter(t => t !== "saldo_settings" && t !== "saldo_charge_reads")) expect(deletion).toContain(`'${table}'`);
    expect(deletion).toContain("public.saldo_outstanding_v1(p_restaurant, null)");
    expect(readFileSync("src/app/api/admin/restaurants/route.ts", "utf8")).toContain('saldo: "apiErr.restaurantDeleteSaldo"');
  });
});

describe("paying with saldo (PR 4 of 6)", () => {
  it("never asks whether saldo is on, and never takes it offline, on an account or on a tip", () => {
    for (const name of ["saldo_quote_till_v1", "saldo_quote_bill_v1", "saldo_open_quote_v1", "saldo_apply_quote_v1",
      "saldo_settle_quote_v1", "ring_pos_saldo_sale_v1", "saldo_pay_bill_v1", "saldo_lock_orders_v1"]) {
      expect(body(name), name).not.toMatch(/saldo_available_v1|allows_saldo|effective_restaurant_plan|plan_status/);
    }
    expect(section).toContain("account_id is null and tip = 0");
    expect(body("saldo_lock_orders_v1")).toContain("saldo_refused:on_account");
  });

  it("ties every saldo payment to one debit both ways", () => {
    expect(section).toMatch(/create constraint trigger saldo_check_payment_link after insert on payments\s+deferrable initially deferred/);
    expect(section).toMatch(/create constraint trigger saldo_check_payment_link after insert on saldo_entries\s+deferrable initially deferred/);
  });

  it("requires every new parameter", () => {
    for (const [name, args] of SERVER_FUNCTIONS.slice(-14)) {
      const head = section.split(`create or replace function public.${name}(`)[1].split("returns")[0];
      expect(head, `${name}(${args})`).not.toMatch(/default/i);
    }
  });
});

describe("giving back a sale paid with saldo (PR 5a)", () => {
  const fn = (name: string) => schema.split(`create or replace function public.${name}(`).slice(1).map(part => part.split(/end;? ?\$\$;|\$\$;/)[0]);

  it("credits in the transaction that writes the refund, in both return writers, and nowhere else", () => {
    for (const name of ["prepare_order_refund", "return_on_order_v1"]) {
      const [writer] = fn(name);
      expect(writer, name).toContain("when ");
      expect(writer, name).toMatch(/->>'method' = 'saldo' then 'saldo'/);
      const credit = writer.indexOf("if g.source = 'saldo' then perform public.saldo_return_operation_v1(p_restaurant, v_operation, p_actor)");
      expect(credit, name).toBeGreaterThan(writer.search(/insert into refund_allocations ?\(/));
    }
    expect([...schema.matchAll(/perform public\.saldo_return_operation_v1\(/g)]).toHaveLength(2);
    expect(section).not.toMatch(/grant execute on function public\.saldo_return_operation_v1/);
  });

  it("checks the refund and its credit against each other from all three tables, at commit", () => {
    for (const table of ["refund_allocations", "saldo_entries", "saldo_lot_returns"]) {
      expect(section).toMatch(new RegExp(`create constraint trigger saldo_check_return_link after insert on ${table}\\s+deferrable initially deferred`));
    }
    expect(section).toContain("drop function if exists public.saldo_block_refund_v1();");
    expect(section).not.toContain("create trigger a_saldo_block_refund");
    expect(section).toContain("create trigger saldo_guard_immutable before update or delete on saldo_lot_returns");
  });

  it("never asks whether the account, its card, its caps or the plan still allow it", () => {
    expect(body("saldo_return_operation_v1")).not.toMatch(/saldo_available_v1|check_credential|max_balance|'frozen'|card_id|plan_status/);
  });

  it("is seen by both readers of returns and by the next spend", () => {
    const readers = fn("order_return_events_v1");
    expect(readers).toHaveLength(2);
    for (const reader of readers) expect(reader.match(/'cash', 'terminal', 'saldo'/g)).toHaveLength(2);
    expect(body("saldo_debit_v1")).toContain("public.saldo_lot_returns");
  });

  it("leaves a sale without saldo on its old plan", () => {
    const [writer] = fn("return_on_order_v1");
    expect(writer).toMatch(/v_left_p := v_pr; v_left_t := v_tr;[\s\S]*if v_saldo_paid > 0 then[\s\S]*v_left_p := v_pr - v_left_s;\s+end if;/);
  });
});

describe("refunding a top-up (PR 5b)", () => {
  it("is a way out: never asks whether saldo is on, the card is there, the account is frozen or a cap allows it", () => {
    for (const name of ["saldo_refund_load_v1", "saldo_settle_refund_v1", "saldo_record_attempt_v1"]) {
      expect(body(name), name).not.toMatch(/saldo_available_v1|check_credential|max_balance|'frozen'|card_id|plan_status/);
    }
    for (const name of ["saldo_refund_load_v1", "saldo_settle_refund_v1"]) {
      expect(body(name), name).toContain("public.saldo_staff_role_v1(p_restaurant, p_actor, array['owner', 'manager'])");
    }
  });

  it("debits before anything can be sent, and no failure credits the balance again", () => {
    const give = body("saldo_refund_load_v1");
    expect(give.indexOf("insert into public.saldo_lot_draws")).toBeGreaterThan(give.indexOf("insert into public.saldo_entries"));
    expect(give.indexOf("saldo_open_attempt_v1")).toBeGreaterThan(give.indexOf("insert into public.saldo_lot_draws"));
    for (const name of ["saldo_settle_refund_v1", "saldo_record_attempt_v1"]) {
      expect(body(name), name).not.toMatch(/saldo_entries|saldo_lot/);
    }
  });

  it("checks a refund and its debit against each other from both tables, at commit", () => {
    for (const table of ["saldo_refunds", "saldo_entries"]) {
      expect(section).toMatch(new RegExp(`create constraint trigger saldo_check_refund_link after insert on ${table}\\s+deferrable initially deferred`));
    }
    expect(section).toContain("create trigger saldo_guard_immutable before update or delete on saldo_refund_payouts");
  });

  it("takes cash handed back out of the drawer that paid it", () => {
    const totals = schema.split("create or replace function public.cash_shift_totals(").at(-1)!.split("$$;")[0];
    expect(totals).toContain("+ sl.amount - sr.amount -");
    expect(body("saldo_outstanding_v1")).toContain("public.saldo_refunds");
  });

  it("widens the old constraints the same way on a new and on an existing database", () => {
    const flat = schema.replace(/\s+/g, " ");
    // PR 5c widened the journal again: both statements of the newest rule agree.
    for (const rule of ["kind in ('load', 'bonus', 'spend', 'return', 'refund', 'clawback', 'clawback_reversal')",
      "(kind = 'clawback' and delta_cents = -amount_cents and paid_delta_cents = -amount_cents and bonus_delta_cents = 0",
      "(kind = 'clawback_reversal' and delta_cents = amount_cents and paid_delta_cents = amount_cents and bonus_delta_cents = 0"]) {
      expect(flat.split(rule), rule).toHaveLength(3);
    }
    expect(flat.split("kind in ('load', 'bonus', 'spend', 'return', 'refund')")).toHaveLength(2);
    expect(flat.split("status in ('due', 'retrying', 'refunded', 'failed')")).toHaveLength(3);
    // The PR 5b step, the new one and the create statement.
    expect(flat.split("(kind = 'refund' and delta_cents = -amount_cents and paid_delta_cents = -amount_cents and bonus_delta_cents = 0")).toHaveLength(4);
  });
});

describe("money pulled back through Stripe (PR 5c)", () => {
  it("never asks whether saldo is on, the card is there or the account is frozen", () => {
    for (const name of ["saldo_apply_dispute_snapshot_v1", "saldo_recover_shortfalls_v1", "saldo_record_dashboard_refund_v1", "saldo_adopt_charge_v1"]) {
      expect(body(name), name).not.toMatch(/saldo_available_v1|check_credential|max_balance|'frozen'|card_id|plan_status/);
    }
  });

  it("applies a dispute only from the verified case, in the transaction that writes its evidence", () => {
    const finish = schema.split("create or replace function public.finish_stripe_dispute_event(")[1].split("$$;")[0];
    expect(finish.indexOf("saldo_apply_dispute_snapshot_v1")).toBeGreaterThan(finish.indexOf("Conflicting immutable dispute transaction"));
    expect(body("saldo_credit_online_load_v1").match(/saldo_adopt_charge_v1/g)).toHaveLength(2);
  });

  it("keeps what a dispute froze out of every available figure and out of the next spend", () => {
    expect(body("saldo_figures_v1")).toContain("public.saldo_clawbacks");
    expect(body("saldo_debit_v1")).toContain("c.frozen_cents");
    expect(body("saldo_return_operation_v1")).toContain("perform public.saldo_recover_shortfalls_v1(v_spend.account_id)");
  });

  it("checks a clawback and its debits against each other from both tables, at commit", () => {
    expect(section).toMatch(/create constraint trigger saldo_check_clawback after insert or update on saldo_clawbacks\s+deferrable initially deferred/);
    expect(section).toMatch(/create constraint trigger saldo_check_clawback after insert on saldo_entries\s+deferrable initially deferred/);
  });
});

describe("saldo's two sides agree", () => {
  it("lists every refusal the SQL raises, and raises every refusal it lists", () => {
    const raised = new Set([...schema.matchAll(/saldo_refused:([a-z_0-9%]+)/g)].map(m => m[1]));
    raised.delete("already_%");
    raised.delete("%"); // the load credit's own catch of any refusal from posting
    raised.add("already_frozen").add("already_active");
    expect([...raised].sort()).toEqual([...SALDO_REFUSALS].sort());
  });

  it("starts every restaurant with the pilot's caps, which a restaurant may lower but never raise", () => {
    const table = section.split("create table if not exists saldo_settings (")[1].split("\n);")[0];
    expect(table).toContain("enabled boolean not null default false");
    for (const [column, cents] of Object.entries(SALDO_PILOT_CAPS)) {
      expect(table, column).toMatch(new RegExp(`${column} (bigint|int) not null default ${cents} `));
    }
    for (const column of ["max_load_cents", "max_balance_cents", "max_card_loads_24h_cents"]) {
      const cents = SALDO_PILOT_CAPS[column as keyof typeof SALDO_PILOT_CAPS];
      expect(table, column).toContain(`check (${column} between 100 and ${cents})`);
    }
  });

  it("offers saldo on Servicio, Casa and Grupo only, and asks the tier and the switch", () => {
    expect(section).toContain("update plan_limits set allows_saldo = (plan in ('servicio', 'casa', 'grupo'))");
    const available = body("saldo_available_v1");
    expect(available).toContain("public.effective_restaurant_plan(p_restaurant) and l.allows_saldo");
    expect(available).toContain("s.enabled");
    expect(drop).toContain("alter table if exists plan_limits drop column if exists allows_saldo;");
  });
});
