import { expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { OPEN_BILL_HOURS } from "@/lib/table-bill";
import { MEMBER_POLL_MS } from "@/lib/poll";
const read = (path: string) => readFileSync(path, "utf8");
const schema = read("supabase/schema.sql");

it("M2: only new phones consume one of five pending places, under the table lock", () => {
  const request = schema.split("create or replace function public.request_table_member(")[1].split("end; $$;")[0];
  const cap = request.indexOf("count(*)");
  expect(cap).toBeGreaterThan(request.indexOf("for update"));
  expect(request).toContain("if not found and not v_created");
  expect(request).toContain("session_id = v_session and status = 'pending'");
  expect(request).toContain(") >= 5 then");
  expect(request).toContain("'status', 'full', 'sessionId', v_session, 'diner', null");
  expect(cap).toBeLessThan(request.indexOf("insert into table_session_members"));
});

it("keeps the credential table private and included in reset and public-key sweeps", () => {
  expect(schema).toContain("alter table table_session_members enable row level security");
  expect(schema).toContain("revoke all on table_session_members from anon");
  expect(schema).toContain("revoke all on table_session_members from public, authenticated");
  expect(schema).not.toMatch(/grant select on table_session_members to (?:anon|authenticated)/);
  expect(read("supabase/drop.sql")).toContain("drop table if exists table_session_members cascade");
  expect(read("scripts/rls-check.mjs")).toContain('"table_session_members"');
});
it("decides the first phone under a table lock, with the same sitting lifetime as the app", () => {
  const request = schema.split("create or replace function public.request_table_member(")[1].split("end; $$;")[0];
  expect(request.indexOf("for update")).toBeLessThan(request.indexOf("insert into table_sessions"));
  expect(request).toContain("case when v_created then 'approved' else 'pending' end");
  expect(request).toContain(`interval '${OPEN_BILL_HOURS} hours'`);
  const decide = schema.split("create or replace function public.decide_table_member(")[1].split("end; $$;")[0];
  expect(decide).toContain("s.restaurant_id = p_restaurant and s.table_id = p_table");
  expect(decide).toContain("s.closed_at is null");
  expect(decide).toContain("session_id = v_session and token_hash = p_hash and status = 'approved'");
  expect(decide).toContain("and status = 'pending'");
});
it("bill, splits and new orders derive the diner from the verified membership", () => {
  for (const route of ["split/route.ts", "split/join/route.ts", "split/pay/route.ts"]) {
    const code = read(`src/app/api/${route}`);
    expect(code).toContain("await tableMember(req");
    expect(code).toContain("const diner = member.id");
  }
  expect(read("src/app/api/checkout/route.ts")).toContain("diner: admission?.diner ?? body.diner");
  expect(read("src/lib/bill-data.ts")).not.toContain("mine ??");
  expect(read("src/lib/table-party-server.ts")).toContain('.eq("session_id", sessionId)');
  expect(read("src/app/api/bill/pay/route.ts")).not.toContain("billWindowStart");
});
it("keeps both admission screens live by polling, without granting browsers the credential rows", () => {
  expect(MEMBER_POLL_MS).toBe(5000);
  expect(read("src/hooks/useTableMembership.ts")).toContain("pollAfterSettle(read, MEMBER_POLL_MS");
  expect(read("src/hooks/useTableMembership.ts")).toContain("poll.stop()");
  // The floor's poll is chained: the next read waits for the last to settle.
  expect(read("src/hooks/usePendingPhones.ts")).toContain("pollAfterSettle(read, MEMBER_POLL_MS");
  expect(read("src/hooks/usePendingPhones.ts")).toContain("poll.stop()");
  expect(read("src/components/dashboard/ServiceRequestsBar.react-component.tsx")).toContain("usePendingPhones(restaurantId, canSettle)");
  expect(read("src/app/api/table-membership/route.ts")).toContain("actingFrontOfHouse()");
});

it("scopes the read-only admission RPC to the table, its sitting and the caller's credential", () => {
  const signature = "public.read_table_admission_v1(uuid, uuid, text)";
  const reader = schema.split("create or replace function public.read_table_admission_v1(")[1]?.split("$$;")[0] ?? "";
  expect(reader).toContain("stable security invoker");
  expect(reader).toContain("table_id = p_table and restaurant_id = p_restaurant and closed_at is null");
  expect(reader).toContain("session_id = v_session and token_hash = p_hash");
  expect(reader).toContain("status = 'pending'");
  expect(reader).not.toMatch(/\b(?:for update|insert into|delete from|update public)\b/i);
  expect(schema).toContain(`revoke all on function ${signature} from public, anon, authenticated;`);
  expect(schema).toContain(`grant execute on function ${signature} to service_role;`);
  expect(read("supabase/drop.sql")).toContain(`drop function if exists ${signature};`);
});
