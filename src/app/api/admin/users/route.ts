import { requestLocale } from "@/lib/i18n";
import { auditedAdminAction, type AdminAuditContext } from "@/lib/admin-audit";
import { NextRequest, NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { passwordTooShort } from "@/lib/password";
import { cleanRestaurantName, RESTAURANT_NAME_MAX } from "@/lib/restaurant-name";
import { getPlatformAdmin } from "@/lib/admin";
import { adminForbidden } from "@/lib/admin-refusal";
import { createAdminClient } from "@/lib/supabase/admin";
import { logUserChange } from "@/lib/user-log";
import { isStaffOwnerCap, MAX_STAFF_OWNERS, staffOwnerCapResponse } from "@/lib/staff-owner-cap";

export const runtime = "nodejs";

const ROLES: readonly string[] = ["admin", "owner", "manager", "waiter", "cashier", "kitchen"];

// POST /api/admin/users — a platform admin creates any kind of login:
// another admin, a founding owner (with a new restaurant), or a team member
// (owner/manager/kitchen) of an existing restaurant. A new admin has no
// second factor yet: with ADMIN_MFA_REQUIRED=1 their first sign-in lands on
// /dashboard/admin/mfa, and no admin page or action opens until they enrol.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function createUser(req: NextRequest, audit: AdminAuditContext<{
  email?: string;
  password?: string;
  role?: string;
  restaurantId?: string;
  restaurantName?: string;
}>) {
  const admin = await getPlatformAdmin();
  if (!admin) return await adminForbidden();

  const { body } = audit;
  if (!body) return await apiError("apiErr.invalidRequest", 400);
  const { email, password, role, restaurantId, restaurantName } = body;
  if (typeof email !== "string" || !/^\S+@\S+\.\S+$/.test(email)) {
    return await apiError("apiErr.email", 400);
  }
  if (passwordTooShort(password ?? "")) {
    return await apiError("apiErr.password8", 400);
  }
  if (!ROLES.includes(role ?? "")) {
    return await apiError("apiErr.pickRole", 400);
  }
  if (
    role !== "admin" &&
    !restaurantId &&
    !(role === "owner" && restaurantName?.trim())
  ) {
    return await apiError("apiErr.pickRestaurant", 400);
  }
  // Checked before the login exists, so a name the database refuses never
  // leaves a login with no restaurant.
  if (role === "owner" && !restaurantId && !cleanRestaurantName(restaurantName)) {
    return await apiError("apiErr.restaurantNameLength", 400, { n: RESTAURANT_NAME_MAX });
  }

  const db = createAdminClient();

  // Owner cap applies when attaching a co-owner to an existing restaurant.
  if (role === "owner" && restaurantId) {
    const { data: r } = await db
      .from("restaurants")
      .select("owner_id")
      .eq("id", restaurantId)
      .single();
    const { count } = await db
      .from("staff")
      .select("id", { count: "exact", head: true })
      .eq("restaurant_id", restaurantId)
      .eq("role", "owner");
    if ((r?.owner_id ? 1 : 0) + (count ?? 0) >= MAX_STAFF_OWNERS) {
      return await staffOwnerCapResponse();
    }
  }

  const { data: created, error: userErr } = await db.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { locale: requestLocale(req) },
  });
  if (userErr || !created.user) {
    if (userErr?.message) {
      console.error("admin create user failed:", userErr.message);
      return await apiError("apiErr.staffAdd", 400);
    }
    return await apiError("apiErr.loginCreate", 400);
  }

  audit.targetId = created.user.id;
  try {
    if (role === "admin") {
      const { error } = await db
        .from("platform_admins")
        .insert({ user_id: created.user.id, email });
      if (error) throw error;
    } else if (role === "owner" && !restaurantId) {
      // The tier and its state, spelled out. `plan_status` defaults to
      // 'trialing' and `trial_ends_at` to nothing, so an insert that mentions
      // neither starts a trial that cannot end — `expired(null)` is false, so
      // `getPlan` never settles it — and the owner's plan screen reads
      // "Prueba · quedan 0 días" for ever, on a plan that is not a trial.
      //
      // Nothing was being given away: `plan` defaults to 'carta', the free
      // tier, so the limits were already right. It was the status that lied.
      // A restaurant opened from the admin screen starts on the free tier,
      // active; the thirty-day trial belongs to somebody signing themselves up.
      const { error } = await db.from("restaurants").insert({
        name: (restaurantName ?? "").trim(),
        owner_id: created.user.id,
        plan: "carta",
        plan_status: "active",
      });
      if (error) throw error;
    } else {
      const { error } = await db.from("staff").insert({
        restaurant_id: restaurantId,
        user_id: created.user.id,
        email,
        role,
      });
      if (isStaffOwnerCap(error)) {
        await db.auth.admin.deleteUser(created.user.id);
        return await staffOwnerCapResponse();
      }
      if (error) throw error;
      await logUserChange(restaurantId ?? "", admin.email, "created", role ?? "", email);
    }
  } catch {
    await db.auth.admin.deleteUser(created.user.id); // roll back the login
    return await apiError("apiErr.loginAttach", 500);
  }

  return NextResponse.json({ ok: true });
}

// PATCH /api/admin/users — a platform admin edits a login: name, email, a
// password reset (sets a NEW one; the old is never readable), and — for team
// members — the role. Founding-owner and admin roles can't be changed here.
async function updateUser(_req: NextRequest, { body }: AdminAuditContext<{
  userId?: string;
  fullName?: string;
  email?: string;
  password?: string;
  role?: string;
}>) {
  const admin = await getPlatformAdmin();
  if (!admin) return await adminForbidden();

  if (!body) return await apiError("apiErr.invalidRequest", 400);
  const { userId, fullName, email, password, role } = body;
  if (!userId) return await apiError("apiErr.invalidRequest", 400);
  if (email !== undefined && !/^\S+@\S+\.\S+$/.test(email)) {
    return await apiError("apiErr.email", 400);
  }
  if (password !== undefined && passwordTooShort(password)) {
    return await apiError("apiErr.newPassword8", 400);
  }
  if (role !== undefined && !["owner", "manager", "waiter", "cashier", "kitchen"].includes(role)) {
    return await apiError("apiErr.pickValidRole", 400);
  }

  const db = createAdminClient();
  const { data: member } = await db
    .from("staff")
    .select("id, restaurant_id, email, role")
    .eq("user_id", userId)
    .single();

  // Role changes only make sense for team members (a founding owner's or
  // admin's role isn't a staff row).
  if (role !== undefined && !member) {
    return await apiError("apiErr.teamRolesOnly", 400);
  }
  if (role === "owner" && member && member.role !== "owner") {
    const { data: r } = await db
      .from("restaurants")
      .select("owner_id")
      .eq("id", member.restaurant_id)
      .single();
    const { count } = await db
      .from("staff")
      .select("id", { count: "exact", head: true })
      .eq("restaurant_id", member.restaurant_id)
      .eq("role", "owner");
    if ((r?.owner_id ? 1 : 0) + (count ?? 0) >= MAX_STAFF_OWNERS) {
      return await staffOwnerCapResponse();
    }
  }

  // Auth-side updates (email / new password) — Supabase handles the secrets.
  if (email !== undefined || password !== undefined) {
    const { error } = await db.auth.admin.updateUserById(userId, {
      ...(email !== undefined ? { email, email_confirm: true } : {}),
      ...(password !== undefined ? { password } : {}),
    });
    if (error) {
      console.error("admin update user failed:", error.message);
      return await apiError("apiErr.staffRow", 400);
    }
  }

  if (fullName !== undefined) {
    const { error } = await db.from("profiles").upsert({
      user_id: userId,
      full_name: String(fullName).trim(),
      updated_at: new Date().toISOString(),
    });
    if (error) return await apiError("apiErr.nameSave", 500);
  }

  // Keep the denormalised emails + role in sync.
  if (member) {
    const changes: Record<string, string> = {};
    if (email !== undefined) changes.email = email;
    if (role !== undefined && role !== member.role) changes.role = role;
    if (Object.keys(changes).length > 0) {
      const { error } = await db.from("staff").update(changes).eq("id", member.id);
      if (isStaffOwnerCap(error)) return await staffOwnerCapResponse();
      if (error) return await apiError("apiErr.staffRow", 500);
    }
    await logUserChange(
      member.restaurant_id,
      admin.email,
      "updated",
      role ?? member.role,
      email ?? member.email,
    );
  }
  if (email !== undefined) {
    await db.from("platform_admins").update({ email }).eq("user_id", userId);
  }

  return NextResponse.json({ ok: true });
}

// DELETE /api/admin/users — a platform admin removes any login. Founding
// owners must have their restaurant deleted (or transferred) first.
async function deleteUser(_req: NextRequest, { body }: AdminAuditContext) {
  const admin = await getPlatformAdmin();
  if (!admin) return await adminForbidden();

  if (!body) return await apiError("apiErr.invalidRequest", 400);
  const { userId } = body;
  // Shape-checked before it reaches Postgres: a malformed id threw inside the
  // uuid comparison and the route answered 500 with an empty body, which tells
  // the admin screen nothing it can show.
  if (typeof userId !== "string" || !UUID.test(userId)) {
    return await apiError("apiErr.invalidRequest", 400);
  }
  if (userId === admin.userId) {
    return await apiError("apiErr.ownAdminLogin", 409);
  }

  const db = createAdminClient();

  const { data: owned } = await db
    .from("restaurants")
    .select("id, name")
    .eq("owner_id", userId)
    .single();
  if (owned) {
    return await apiError("apiErr.foundedRestaurant", 409, { name: owned.name });
  }

  // Capture staff membership before it cascades away, so we can log it.
  const { data: member } = await db
    .from("staff")
    .select("restaurant_id, email, role")
    .eq("user_id", userId)
    .single();

  const { error } = await db.auth.admin.deleteUser(userId);
  if (error) return await apiError("apiErr.loginDelete", 500);

  if (member)
    await logUserChange(member.restaurant_id, admin.email, "deleted", member.role, member.email);
  return NextResponse.json({ ok: true });
}

export const POST = auditedAdminAction("login.create", createUser);
export const PATCH = auditedAdminAction("login.update", updateUser);
export const DELETE = auditedAdminAction("login.delete", deleteUser);
