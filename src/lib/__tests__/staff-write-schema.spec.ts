import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const schema = readFileSync("supabase/schema.sql", "utf8");
const reset = readFileSync("supabase/drop.sql", "utf8");
function definition(name: string): string {
  const body = schema.split(`create or replace function public.${name}(`)[1]?.split("$$;")[0];
  expect(body, name).toBeDefined();
  return body!;
}

it.each([
  ["reserve_staff_invite_v1", "insert into public.staff", "uuid, uuid, uuid, text, text"],
  ["change_staff_role_v1", "update public.staff", "uuid, uuid, uuid, text"],
  ["remove_staff_login_v1", "delete from auth.users", "uuid, uuid, uuid"],
])("%s guards its write inside the same transaction", (name, write, signature) => {
  const body = definition(name);
  const guard = body.indexOf("if not public.lock_staff_owner_v1(p_restaurant, p_actor)");
  expect(guard).toBeGreaterThan(-1);
  expect(body.indexOf(write)).toBeGreaterThan(guard);
  expect(schema).toContain(`revoke all on function public.${name}(${signature}) from public, anon, authenticated;`);
  expect(schema).toContain(`grant execute on function public.${name}(${signature}) to service_role;`);
  expect(reset).toContain(`drop function if exists public.${name}(${signature});`);
  expect(definition("lock_staff_owner_v1")).toMatch(/from public\.restaurants[\s\S]*for no key update[\s\S]*p_actor = v_founder[\s\S]*user_id = p_actor and role = 'owner' for share/);
});

it("serializes new owner seats under the restaurant lock before counting", () => {
  expect(schema.includes("create trigger staff_owner_cap before insert or update of role, restaurant_id on public.staff\n"
    + "  for each row execute function public.enforce_staff_owner_cap_v1();")).toBe(true);
  expect(definition("enforce_staff_owner_cap_v1")).toMatch(
    /new\.role <> 'owner'[\s\S]*old\.role = 'owner' and old\.restaurant_id = new\.restaurant_id[\s\S]*from public\.restaurants[\s\S]*for no key update[\s\S]*count\(\*\) from public\.staff where restaurant_id = new\.restaurant_id and role = 'owner'[\s\S]*v_founder is null then 0 else 1 end >= 3/,
  );
});

it("removes the browser's membership-only path and cascades the membership from Auth", () => {
  expect(schema).toContain('drop policy if exists "owner deletes staff" on staff;');
  expect(schema.includes('create policy "owner deletes staff"')).toBe(false);
  expect(schema).toContain("revoke delete on public.staff from public, anon, authenticated;");
  expect(schema).toMatch(/create table if not exists staff \([\s\S]*?user_id +uuid not null unique references auth\.users\(id\) on delete cascade/);
  expect(definition("remove_staff_login_v1")).toMatch(
    /from public\.staff where id = p_member and restaurant_id = p_restaurant[\s\S]*delete from auth\.users where id = v_member\.user_id/,
  );
});

it("limits failed-invite cleanup to the original unconfirmed login", () => {
  expect(definition("discard_staff_invite_v1")).toMatch(
    /from auth\.users where id = p_user for update[\s\S]*delete from auth\.users u where u\.id = p_user and u\.email_confirmed_at is null[\s\S]*u\.raw_app_meta_data->>'staff_invite_restaurant' = p_restaurant::text/,
  );
});
