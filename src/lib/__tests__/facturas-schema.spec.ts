import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const sql = readFileSync("supabase/schema.sql", "utf8");
const drop = readFileSync("supabase/drop.sql", "utf8");
const section = sql.slice(sql.indexOf("-- Facturas, PR 1 of 3"));
const fn = (name: string): string =>
  section.slice(section.indexOf(`create or replace function public.${name}(`)).split("$$;")[0];
const table = (name: string): string =>
  section.split(`create table if not exists ${name} (`)[1].split("\n);")[0];

const TABLES = ["cfdi_requests", "cfdi_claims", "cfdi_request_private", "cfdi_files", "cfdi_events", "cfdi_purge_queue", "cfdi_upload_reservations"];
const FUNCTIONS: Record<string, string> = {
  cfdi_may_manage_v1: "uuid, uuid",
  cfdi_lock_orders_v1: "uuid, uuid[], uuid",
  cfdi_sale_month_v1: "uuid, uuid[], text",
  cfdi_submit_v1: "uuid, text, uuid[], text, date, numeric, text, text, text, text, text, text, text, text, text, uuid",
  cfdi_match_v1: "uuid, uuid, uuid, uuid[]",
  cfdi_transition_v1: "uuid, uuid, uuid, text, text, text",
  cfdi_purge_v1: "",
  cfdi_record_file_v1: "uuid, uuid, uuid, text, uuid, int, text, uuid, boolean",
};

describe("facturas data is server-only", () => {
  it("has its section and every table", () => {
    expect(section.length).toBeGreaterThan(1000);
    for (const t of TABLES) expect(section).toContain(`create table if not exists ${t} (`);
  });

  it("enables RLS and revokes every factura table from the public keys", () => {
    for (const t of TABLES) {
      expect(section).toContain(`alter table public.${t} enable row level security;`);
      expect(section).toMatch(new RegExp(`revoke all on ${t} from anon, authenticated, public[,;]`));
      expect(section).not.toMatch(new RegExp(`grant [^;]* on (public\\.)?${t} to (anon|authenticated)`));
    }
  });

  it("keeps the history append-only through the functions", () => {
    expect(section).toContain("revoke all on cfdi_events from anon, authenticated, public, service_role;");
    expect(section).toContain("grant select on public.cfdi_events to service_role;");
    expect(section).toContain("revoke all on sequence cfdi_events_id_seq from anon, authenticated, public;");
    expect(section).toContain("grant select, update on public.cfdi_purge_queue to service_role;");
  });

  it("writes file rows only through the finalizer, and keeps reservations from every key", () => {
    expect(section).toContain("revoke insert, update, delete on public.cfdi_files from service_role;");
    expect(section).toContain("grant select on public.cfdi_files to service_role;");
    expect(section).not.toMatch(/grant [^;]*(insert|update|delete)[^;]* on public\.cfdi_files/);
    expect(section).toContain("revoke all on cfdi_upload_reservations from anon, authenticated, public, service_role;");
    expect(section).not.toMatch(/grant [^;]* on (public\.)?cfdi_upload_reservations/);
    // A reservation outlives its request and its restaurant, like a queued deletion.
    expect(table("cfdi_upload_reservations")).not.toMatch(/references/);
  });

  it("makes every factura function a definer with a fixed search path, callable by the server only", () => {
    const created = [...section.matchAll(/create or replace function public\.(cfdi_[a-z0-9_]+)\(/g)].map(m => m[1]);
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
    const claims = table("cfdi_claims");
    expect(claims).toContain("order_id      uuid not null unique");
    expect(claims).toContain("references orders(restaurant_id, id) on delete cascade");
    for (const t of ["cfdi_claims", "cfdi_request_private", "cfdi_files", "cfdi_events"]) {
      expect(table(t), t).toContain("references cfdi_requests(restaurant_id, id) on delete cascade");
    }
    // A pending storage deletion outlives its request and its restaurant.
    expect(table("cfdi_purge_queue")).not.toMatch(/references/);
  });

  it("requires a reason exactly when rejected, a folio fiscal when issued, and a derived storage key", () => {
    expect(section).toContain("check ((status = 'rejected') = (rejection_reason is not null))");
    expect(section).toContain("check ((status = 'issued') = (cfdi_uuid is not null and issued_at is not null))");
    expect(section).toContain("rfc ~ '^[A-ZÑ&]{3,4}[0-9]{6}[A-Z0-9]{3}$'");
    expect(section).toContain("case kind when 'pdf' then 5242880 else 1048576 end");
    expect(section).toContain(`add constraint cfdi_files_object_key check (
  object_key = restaurant_id::text || '/' || request_id::text || '/' || kind
    || coalesce('/' || upload_id::text, '')
);`);
    expect(section).toContain("(upload_id is not null and kind = 'xml') = (stamp_uuid is not null)");
  });

  it("locks the restaurant before the request, the staff row and the orders", () => {
    for (const name of ["cfdi_submit_v1", "cfdi_match_v1", "cfdi_transition_v1"]) {
      const body = fn(name);
      const restaurant = body.search(/from public\.restaurants r\s+where r\.id = p_restaurant for share/);
      expect(restaurant, name).toBeGreaterThan(0);
      expect(restaurant, name).toBeLessThan(body.indexOf("cfdi_may_manage_v1"));
      const orders = body.indexOf("cfdi_lock_orders_v1");
      expect(body.indexOf("cfdi_may_manage_v1"), name).toBeLessThan(orders);
    }
    for (const name of ["cfdi_match_v1", "cfdi_transition_v1"]) {
      const body = fn(name);
      expect(body.indexOf("for update"), name).toBeLessThan(body.indexOf("cfdi_may_manage_v1"));
    }
    expect(fn("cfdi_may_manage_v1")).toContain("st.role in ('owner', 'manager', 'contador') for share");
  });

  it("locks the orders before it looks for claims, and counts only settled sales with a total", () => {
    const body = fn("cfdi_lock_orders_v1");
    expect(body.indexOf("order by o.id for no key update")).toBeGreaterThan(0);
    expect(body.indexOf("for no key update")).toBeLessThan(body.indexOf("from public.cfdi_claims c"));
    expect(body).toContain("o.paid and not o.written_off and o.total > 0 and o.status not in ('cancelled', 'pending_payment')");
  });

  it("dates a sale only by the ledger, and sends anything else to review", () => {
    const month = fn("cfdi_sale_month_v1");
    expect(month).toContain("from public.payment_allocations a");
    expect(month).toContain("count(distinct order_id) from paid) = cardinality(p_orders)");
    expect(month).toContain("(select count(*) from months) = 1");
    expect(month).not.toContain("created_at, o.created_at");
    const submit = fn("cfdi_submit_v1");
    expect(submit).toContain("v_review := v_month is null;");
    expect(submit).toMatch(/p_source <> 'assisted' and v_month is not null\s+and clock_timestamp\(\) >=/);
    expect(submit).not.toMatch(/\bnow\(\) >=/);
  });

  it("lets only a manager record an assisted request", () => {
    const submit = fn("cfdi_submit_v1");
    expect(submit).toContain("if p_source = 'assisted' and not public.cfdi_may_manage_v1(p_restaurant, p_staff_user) then");
    expect(submit).toContain("(p_source = 'assisted' or p_staff_user is null)");
  });

  it("issues only a matched, still-settled sale with both files, and names a taken folio fiscal", () => {
    const body = fn("cfdi_transition_v1");
    expect(body).toContain("delete from public.cfdi_claims");
    expect(body).toContain("'files_missing'");
    expect(body).toContain("if v_orders is null then return 'unmatched'; end if;");
    expect(body).toMatch(/cfdi_lock_orders_v1\(p_restaurant, v_orders, p_request\) <> 'ok' then\s+update public\.cfdi_requests set needs_review = true/);
    expect(body).toContain("exception when unique_violation then");
    expect(body).toContain("if v_constraint = 'cfdi_requests_cfdi_uuid' then return 'uuid_taken'; end if;");
    expect(section).toContain("create unique index if not exists cfdi_requests_cfdi_uuid on cfdi_requests");
    expect(body).toContain("purge_after = now() + interval '90 days'");
  });

  it("issues only finalized files, with the folio fiscal the XML's timbre carries", () => {
    const body = fn("cfdi_transition_v1");
    expect(body).toMatch(/f\.purged_at is null\s+and f\.upload_id is not null\) < 2 then\s+return 'files_missing';/);
    const mismatch = body.indexOf("then return 'stamp_mismatch'");
    expect(mismatch).toBeGreaterThan(body.indexOf("'files_missing'"));
    expect(mismatch).toBeLessThan(body.indexOf("set status = 'issued'"));
    expect(body).toContain("f.kind = 'xml' and f.purged_at is null and f.stamp_uuid = v_uuid::uuid");
  });

  it("finalizes an upload under the request's lock, only for a stored object it reserved", () => {
    const body = fn("cfdi_record_file_v1");
    expect(body.indexOf("from public.restaurants where id = p_restaurant for share"))
      .toBeLessThan(body.indexOf("for update"));
    expect(body.indexOf("for update")).toBeLessThan(body.indexOf("cfdi_may_manage_v1"));
    expect(body).toContain("v_status <> 'in_progress'");
    expect(body).toContain("(p_kind = 'xml') <> (p_stamp_uuid is not null)");
    expect(body).toContain("clock_timestamp() + interval '15 minutes'");
    expect(body).toMatch(/where object_key = v_key and expires_at > clock_timestamp\(\) for update;\s+if not found then return 'illegal'/);
    expect(body).toContain("from storage.objects where bucket_id = 'cfdi-files' and name = v_key");
    expect(body).toContain("delete from public.cfdi_upload_reservations where object_key = v_key;");
    // A refusal after the upload expires the reservation, so the purge deletes the object.
    expect(body).toContain("update public.cfdi_upload_reservations set expires_at = clock_timestamp() where object_key = v_key;");
  });

  it("matches a typed request through the same claim path and cutoff", () => {
    const body = fn("cfdi_match_v1");
    expect(body).toContain("v_state := public.cfdi_lock_orders_v1(p_restaurant, v_orders, p_request);");
    expect(body).toContain("v_request.created_at >= (v_month::timestamp + interval '1 month') at time zone v_zone");
    expect(body).toContain("insert into public.cfdi_claims");
  });

  it("purge removes the due fiscal data and queues its documents for deletion", () => {
    const body = fn("cfdi_purge_v1");
    expect(body).toContain("delete from public.cfdi_request_private where purge_after < clock_timestamp()");
    expect(body).toContain("update public.cfdi_files f set purged_at = clock_timestamp()");
    expect(body).toContain("insert into public.cfdi_purge_queue (object_key, restaurant_id, request_id)");
    expect(body).toContain("'system', 'purged'");
    expect(body).not.toMatch(/delete from public\.cfdi_(requests|claims|events|files)\b/);
    expect(body).toContain("delete from public.cfdi_upload_reservations where expires_at <= clock_timestamp()");
    expect(body).toContain("from storage.objects o");
    expect(body).toContain("returning f.object_key, f.restaurant_id, f.request_id");
    expect(body).toContain("union select object_key, restaurant_id, request_id from files");
  });
});

describe("contador and stored invoice files", () => {
  const schema = readFileSync("supabase/schema.sql", "utf8");
  it("admits contador to invoices and keeps it out of works_at", () => {
    expect(schema).toMatch(/st\.role in \('owner', 'manager', 'contador'\)/);
    expect(schema).toMatch(/s\.user_id = auth\.uid\(\)\s+and s\.role <> 'contador'/);
  });
  it("keeps the invoice bucket private and queues both derived keys on purge and deletion", () => {
    expect(schema).toMatch(/values \('cfdi-files', 'cfdi-files', false\)/);
    expect(schema.match(/cross join \(values \('pdf'\), \('xml'\)\) k\(kind\)/g)?.length).toBe(2);
  });
  it("queues every registered file and expires every reservation when a restaurant is deleted", () => {
    const body = schema.slice(schema.indexOf("create or replace function public.admin_delete_restaurant(")).split("$$;")[0];
    const files = body.indexOf("select f.object_key, f.restaurant_id, f.request_id from public.cfdi_files f");
    expect(files).toBeGreaterThan(0);
    expect(body).toContain("not exists (select 1 from public.cfdi_purge_queue q where q.object_key = f.object_key)");
    const reservations = body.indexOf("update public.cfdi_upload_reservations set expires_at = clock_timestamp()");
    expect(reservations).toBeGreaterThan(0);
    for (const at of [files, reservations]) expect(at).toBeLessThan(body.indexOf("foreach v_table in array"));
  });
});
