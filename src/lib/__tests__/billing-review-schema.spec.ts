import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const sql = readFileSync("supabase/schema.sql", "utf8");
const drop = readFileSync("supabase/drop.sql", "utf8");

it("serializes a POS insert with suspension and permits the manager's retained receipt", () => {
  const guard = sql.split("function public.guard_pos_order_during_suspension_v1()")[1]?.split("$$;")[0];
  expect(guard).toMatch(/select suspended_at[\s\S]+where id = new.restaurant_id for share/);
  expect(guard).toMatch(/current_setting\('tabletap.offline_queue_writer', true\) = new.pos_ref::text[\s\S]+q.restaurant_id = new.restaurant_id and q.pos_ref = new.pos_ref[\s\S]+q.approved_at is null and q.resolved_at is null/);
  expect(guard).toContain("errcode = 'PT424'");
  expect(sql).toMatch(/create trigger a_guard_pos_order_during_suspension_v1 before insert on public.orders\s+for each row when \(new.pos_ref is not null\)/);
});

it("checks the writable restaurant on menu insert, both sides of update, and delete", () => {
  const guard = sql.split("function public.menu_media_writable_v1(p_object_name text)")[1]?.split("$$;")[0];
  expect(guard).toContain("public.storage_restaurant(p_object_name)");
  expect(guard).toContain("public.has_role(v_restaurant, array['manager'])");
  expect(guard).toContain("plan_status <> 'locked' and suspended_at is null and closing_at is null for share");
  const predicate = "(bucket_id <> 'menu' or public.menu_media_writable_v1(name))";
  for (const [verb, conditions] of [
    ["insert", `with check ${predicate}`],
    ["update", `using ${predicate} with check ${predicate}`],
    ["delete", `using ${predicate}`],
  ]) {
    const name = `"menu media ${verb} requires writable restaurant"`;
    expect(sql.replace(/\s+/g, " ")).toContain(`create policy ${name} on storage.objects as restrictive for ${verb} to authenticated ${conditions};`);
    expect(drop).toContain(`drop policy if exists ${name} on storage.objects;`);
  }
});

it("claims price mail only for the current owner and holds an ambiguous delivery for reconciliation", () => {
  const claim = sql.split("function public.claim_plan_price_notice_v1(")[1]?.split("$$;")[0];
  expect(claim).toContain("where id = p_restaurant and owner_id = p_owner for share");
  expect(claim).toMatch(/sent_at is null[\s\S]+for update/);
  expect(claim).toContain("v_notice.mail_owner_id is distinct from p_owner");
  expect(claim).toContain("v_notice.mail_attempted_at <= v_now - interval '23 hours'");
  expect(claim).toContain("mail_attempt_id = coalesce(mail_attempt_id, p_token)");
});
