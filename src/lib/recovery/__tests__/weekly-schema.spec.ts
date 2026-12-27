import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const schema = readFileSync("supabase/schema.sql", "utf8");
const view = (name: string) => schema.split(`create or replace view ${name} as`)[1]?.split(/;\nrevoke/)[0] ?? "";

it("sends on Monday from 08:00 and on Tuesday, about the Monday-to-Sunday week that closed", () => {
  const due = view("weekly_report_candidates");
  expect(due).toContain("now() at time zone r.timezone as local_now");
  expect(due).toContain("(date_trunc('week', clock.local_now) - interval '7 days')::date as starts");
  expect(due).toMatch(/isodow from clock\.local_now\) = 2\s+or \(extract\(isodow from clock\.local_now\) = 1 and clock\.local_now::time >= time '08:00'\)/);
  expect(due).toContain("public.analytics_sales_v1(");
});

it("keeps the addresses to the server, and to confirmed people of a restaurant that is open", () => {
  const people = view("weekly_report_recipients");
  expect(people).toContain("s.role in ('owner', 'manager') and s.user_id is distinct from r.owner_id");
  expect(people).toContain("r.suspended_at is null and r.plan_status is distinct from 'locked'");
  expect(people).toContain("u.email_confirmed_at is not null");
  for (const reader of ["weekly_report_recipients", "weekly_report_candidates", "weekly_reports_due", "weekly_reports", "weekly_report_preferences"]) {
    expect(schema).toContain(`revoke all on ${reader} from anon, authenticated, public, service_role;`);
    expect(schema).toContain(`grant select on ${reader} to service_role;`);
  }
});
