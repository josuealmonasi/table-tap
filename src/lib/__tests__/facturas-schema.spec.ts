import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const sql = readFileSync("supabase/schema.sql", "utf8");
const drop = readFileSync("supabase/drop.sql", "utf8");
const section = sql.slice(sql.indexOf("-- Facturas, PR 1 of 3"));
const fn = (name: string): string =>
  section.slice(section.indexOf(`create or replace function public.${name}(`)).split("$$;")[0];

const TABLES = ["factura_requests", "factura_claims", "factura_request_private", "factura_files", "factura_events"];
const FUNCTIONS: Record<string, string> = {
  factura_may_manage_v1: "uuid, uuid",
  factura_submit_v1: "uuid, text, uuid[], text, date, numeric, text, text, text, text, text, text, text, text, text",
  factura_transition_v1: "uuid, uuid, uuid, text, text, text",
  factura_purge_v1: "",
};

describe("facturas data is server-only", () => {
  it("has its section and every table", () => {
    expect(section.length).toBeGreaterThan(1000);
    for (const t of TABLES) expect(section).toContain(`create table if not exists ${t} (`);
  });

  it("enables RLS and revokes every factura table from the public keys", () => {
    for (const t of TABLES) {
      expect(section).toContain(`alter table public.${t} enable row level security;`);
      expect(section).toContain(`revoke all on ${t} from anon, authenticated, public;`);
      expect(section).not.toMatch(new RegExp(`grant [^;]* on (public\\.)?${t} to (anon|authenticated)`));
    }
  });

  it("makes every factura function a definer with a fixed search path, callable by the server only", () => {
    const created = [...section.matchAll(/create or replace function public\.(factura_[a-z0-9_]+)\(/g)].map(m => m[1]);
    expect(created.sort()).toEqual(Object.keys(FUNCTIONS).sort());
    for (const [name, args] of Object.entries(FUNCTIONS)) {
      expect(fn(name)).toContain("security definer set search_path = ''");
      expect(section).toContain(`revoke all on function public.${name}(${args}) from public, anon, authenticated;`);
      expect(section).toContain(`grant execute on function public.${name}(${args}) to service_role;`);
    }
  });

  it("drops every factura table and exact function signature on reset", () => {
    for (const t of TABLES) expect(drop).toContain(`drop table if exists ${t} cascade;`);
    for (const [name, args] of Object.entries(FUNCTIONS)) {
      expect(drop).toContain(`drop function if exists public.${name}(${args});`);
    }
  });
});

describe("facturas rules live in the database", () => {
  it("reserves each order once and ties every row to its restaurant", () => {
    const claims = section.split("create table if not exists factura_claims (")[1].split("\n);")[0];
    expect(claims).toContain("order_id      uuid not null unique");
    expect(claims).toContain("references orders(restaurant_id, id) on delete cascade");
    for (const t of TABLES.slice(1)) {
      const body = section.split(`create table if not exists ${t} (`)[1].split("\n);")[0];
      expect(body, t).toContain("references factura_requests(restaurant_id, id) on delete cascade");
    }
  });

  it("requires a reason exactly when rejected and a folio fiscal when issued", () => {
    expect(section).toContain("check ((status = 'rechazada') = (rejection_reason is not null))");
    expect(section).toContain("check ((status = 'emitida') = (cfdi_uuid is not null and issued_at is not null))");
    expect(section).toContain("rfc ~ '^[A-ZÑ&]{3,4}[0-9]{6}[A-Z0-9]{3}$'");
    expect(section).toContain("case kind when 'pdf' then 5242880 else 1048576 end");
  });

  it("submit locks the orders before it looks for claims, and closes by the settlement month", () => {
    const body = fn("factura_submit_v1");
    expect(body.indexOf("for no key update")).toBeGreaterThan(0);
    expect(body.indexOf("for no key update")).toBeLessThan(body.indexOf("from public.factura_claims c"));
    expect(body).toContain("o.paid and not o.written_off and o.status not in ('cancelled', 'pending_payment')");
    expect(body).toContain("from public.payment_allocations a");
    expect(body).toMatch(/p_source <> 'assisted'\s+and now\(\) >= \(date_trunc\('month', v_settled_at at time zone v_zone\)/);
  });

  it("transition locks the request, then checks the role inside the lock", () => {
    const body = fn("factura_transition_v1");
    expect(body.indexOf("for update")).toBeLessThan(body.indexOf("factura_may_manage_v1"));
    expect(fn("factura_may_manage_v1")).toContain("st.role in ('owner', 'manager') for share");
    expect(body).toContain("delete from public.factura_claims");
    expect(body).toContain("'files_missing'");
    expect(body).toContain("purge_after = now() + interval '90 days'");
  });

  it("purge removes only the private rows that are due", () => {
    expect(fn("factura_purge_v1")).toContain("delete from public.factura_request_private where purge_after < now()");
  });
});
