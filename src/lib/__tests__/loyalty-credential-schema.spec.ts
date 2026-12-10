import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * The printed loyalty code is a bearer credential (loyalty QR credential,
 * 2026-12-09). Lookups go through a keyed digest, writers take the card id,
 * and schema.sql re-runs on every deploy, so each one-time rewrite must match
 * nothing the second time.
 */
const sql = readFileSync("supabase/schema.sql", "utf8");
const drop = readFileSync("supabase/drop.sql", "utf8");

function fn(name: string): string {
  const start = sql.indexOf(`create or replace function public.${name}(`);
  expect(start, `${name} is missing`).toBeGreaterThan(-1);
  return sql.slice(start, sql.indexOf("\n$$;", start));
}

const byCard: Record<string, string> = {
  loyalty_redeem_by_card: "(uuid, uuid, text, int)",
  loyalty_redeem_once_by_card: "(uuid, uuid, text, int, int, uuid)",
  loyalty_stamp_by_card: "(uuid, uuid, text, uuid)",
  loyalty_adjust_by_card: "(uuid, uuid, text, int, text)",
  set_card_email_by_card: "(uuid, uuid, text, text, text, text, text)",
  attach_loyalty_card_by_card: "(uuid, uuid, uuid, uuid, text, boolean, uuid)",
  loyalty_delete_card_by_card: "(uuid, uuid, text)",
  loyalty_owner_write_by_card: "(uuid, text, boolean)",
};
const serverCallable = Object.keys(byCard).filter(f => f !== "loyalty_redeem_by_card")
  .concat("loyalty_issue_card", "queue_offline_sale", "loyalty_delete_card");
const nobodyCalls: Record<string, string> = {
  loyalty_redeem_by_card: "(uuid, uuid, text, int)",
  loyalty_reissue_card: "(uuid, uuid)",
  loyalty_set_digest: "()",
  redact_accounting_loyalty: "()",
};
const all = [...Object.keys(byCard), "loyalty_issue_card", "loyalty_reissue_card", "loyalty_set_digest",
  "redact_accounting_loyalty", "queue_offline_sale", "loyalty_delete_card"];

describe("loyalty credential functions", () => {
  it.each(all)("%s runs as definer with an empty search_path", name => {
    expect(fn(name)).toMatch(/security definer\s+set search_path = ''/);
    expect(fn(name)).not.toMatch(/security invoker/);
  });

  it.each(Object.keys(byCard))("%s finds the card by id and this restaurant, never by code", name => {
    const body = fn(name);
    expect(body).not.toMatch(/\bcode\s*=\s*p_code\b|p_code\b/);
    expect(body).toMatch(/id = p_card/);
    if (name !== "loyalty_owner_write_by_card") expect(body).toMatch(/restaurant_id = p_restaurant/);
  });

  it("gives the new parameters no defaults", () => {
    for (const name of [...Object.keys(byCard), "loyalty_issue_card", "loyalty_reissue_card"]) {
      const head = fn(name).split(/\)\s*returns/)[0];
      expect(head, name).not.toMatch(/\bdefault\b/);
    }
  });

  it.each(serverCallable)("%s is granted to the server key only", name => {
    expect(sql).toMatch(new RegExp(`grant execute on function public\\.${name}\\([^)]*\\) to service_role;`));
    expect(sql).not.toMatch(new RegExp(`grant execute on function public\\.${name}\\([^)]*\\) to [^;]*\\b(anon|authenticated|public)\\b`));
  });

  it.each(Object.entries(nobodyCalls))("%s is callable by no API role", (name, args) => {
    const sig = args.replace(/[()]/g, "\\$&");
    expect(sql).toMatch(new RegExp(`revoke all on function public\\.${name}${sig} from public, anon, authenticated, service_role;`));
    expect(sql).not.toMatch(new RegExp(`grant execute on function public\\.${name}\\(`));
  });

  it("keeps the old writers callable while deployed code may still use them", () => {
    for (const name of ["loyalty_delete_card(p_restaurant uuid, p_code text", "loyalty_stamp_v2(p_restaurant uuid, p_code text",
      "loyalty_redeem_once(", "attach_loyalty_card_v2(", "set_card_email_v2(", "loyalty_adjust_v1(p_restaurant uuid, p_code text"]) {
      expect(sql).toContain(`create or replace function public.${name}`);
    }
  });

  it("logs a deleted card by its id label, not its printed code", () => {
    expect(fn("loyalty_delete_card_by_card")).toContain("'card=' || upper(substr(replace(id::text, '-', ''), 1, 8))");
    expect(fn("loyalty_delete_card")).not.toMatch(/left\(code/);
  });
});

describe("the keyed digest", () => {
  it("reads its key from Vault and hard-codes none", () => {
    const body = fn("loyalty_set_digest");
    expect(body).toContain("from vault.decrypted_secrets s where s.name = 'loyalty_credential_key'");
    expect(body).toContain("extensions.hmac('loyalty-code|' || new.code, secret, 'sha256')");
    expect(body).toMatch(/length\(secret\) < 32/);
    expect(sql).not.toMatch(/vault\.create_secret\([^)]*loyalty_credential_key/);
  });

  it("issues and reissues 128 random bits generated in Postgres", () => {
    expect(fn("loyalty_issue_card")).toContain("upper(encode(extensions.gen_random_bytes(16), 'hex'))");
    expect(fn("loyalty_reissue_card")).toContain("upper(encode(extensions.gen_random_bytes(16), 'hex'))");
    expect(sql).toContain("check (code ~ '^[0-9A-HJKMNP-TV-Z]{12}$' or code ~ '^[0-9A-F]{32}$')");
  });

  it("drops each trigger before creating it", () => {
    for (const [trigger, table] of [["loyalty_card_digest", "loyalty_cards"], ["redact_accounting_loyalty", "restaurant_accounting_records"]]) {
      const dropped = sql.indexOf(`drop trigger if exists ${trigger} on public.${table};`);
      const created = sql.indexOf(`create trigger ${trigger} `);
      expect(dropped, trigger).toBeGreaterThan(-1);
      expect(dropped, trigger).toBeLessThan(created);
    }
  });
});

describe("one-time rewrites are no-ops on the next deploy", () => {
  it("backfills only cards without a digest", () => {
    expect(sql).toContain("update public.loyalty_cards set code = code where credential_digest is null;");
    expect(sql).not.toMatch(/update public\.loyalty_cards set code = code;/);
  });

  it("lifts the held-receipt guard only when a legacy body is left", () => {
    const scrub = sql.slice(sql.indexOf("if exists (select 1 from public.offline_sale_queue where body ?| array['loyaltyCode', 'loyaltyAttachment'])"));
    expect(scrub.length).toBeLessThan(sql.length);
    const block = scrub.slice(0, scrub.indexOf("end $$;"));
    expect(block).toContain("alter table public.offline_sale_queue disable trigger guard_held_resolution;");
    expect(block).toContain("alter table public.offline_sale_queue enable trigger guard_held_resolution;");
    expect(sql.match(/disable trigger guard_held_resolution/g)).toHaveLength(1);
  });

  it("rewrites only retained rows and lines that still hold a credential", () => {
    const pattern = "'(^| )card=[0-9A-HJKMNP-TV-Z]{4}( |$)'";
    const accounting = sql.slice(sql.indexOf("update public.restaurant_accounting_records set row_data = row_data"));
    expect(accounting.slice(0, accounting.indexOf(";"))).toContain(`row_data->>'detail' ~ ${pattern}`);
    expect(sql).toContain(`where entity = 'loyalty' and detail ~ ${pattern};`);
    expect(sql).toContain("delete from public.rate_limits where bucket ~* '^card-email:[0-9A-HJKMNP-TV-Z]{12}$';");
  });
});

describe("drop.sql", () => {
  it("drops both triggers before their tables", () => {
    expect(drop.indexOf("drop trigger if exists loyalty_card_digest on public.loyalty_cards;"))
      .toBeLessThan(drop.indexOf("drop table if exists loyalty_cards "));
    expect(drop.indexOf("drop trigger if exists redact_accounting_loyalty on public.restaurant_accounting_records;"))
      .toBeLessThan(drop.indexOf("drop table if exists restaurant_accounting_records "));
  });

  it.each([...Object.entries(byCard), ...Object.entries(nobodyCalls), ["loyalty_issue_card", "(uuid, int, jsonb, text)"]])(
    "drops %s with its signature", (name, args) => {
      expect(drop).toContain(`drop function if exists public.${name}${args};`);
    });
});
