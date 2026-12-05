import { requestLocale } from "@/lib/i18n";
import { NextRequest, NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { jsonBody } from "@/lib/json-body";
import { createAdminClient } from "@/lib/supabase/admin";
import { actingOwner } from "@/lib/api-guard";
import { frozenBlocks, seatBlocks, supportSeatBlocks } from "@/lib/plan-guard";
import { inviteStaff } from "@/lib/staff-invite";
import { logUserChange } from "@/lib/user-log";
import { getPlan, allPlans } from "@/lib/plan-server";
import { assignableRoles, cheapestWith, planLabel, type TeamRole } from "@/lib/plan";
import { siteOrigin } from "@/lib/site-origin";
import { normalizeEmail } from "@/lib/email";
import { accountsOpenedBy, rotateAccountCodes, rotatePrintToken } from "@/lib/staff-removal";
import { isStaffOwnerCap, staffOwnerCapResponse } from "@/lib/staff-owner-cap";
import { staffSeatWriteRefusal } from "@/lib/staff-seat-limit";

export const runtime = "nodejs";

const ROLES: readonly string[] = ["owner", "manager", "waiter", "cashier", "kitchen", "support"];

// POST /api/staff — an owner invites a team member (owner / manager / waiter /
// kitchen). We email them an invite link to set their own password, so the
// owner never handles someone else's credentials.
export async function POST(req: NextRequest) {
  // Who is asking, before what they sent. The address was checked first, so
  // the only request the roles gate could use to prove an owner gets past the
  // role check was a well-formed address — one that already had an account,
  // so Supabase would refuse to invite it. That made every roles:prod run ask
  // production to invite somebody, and kept it harmless only as long as the
  // account stayed there and stayed confirmed.
  const actor = await actingOwner();
  if (!actor) return await apiError("apiErr.forbidden", 403);

  const body = await jsonBody<{ email?: string; role?: string }>(req);
  if (!body) return await apiError("apiErr.invalidRequest", 400);
  const { role } = body;
  // Stored as the login stores it: Auth lowercases the address, and the
  // activity log names people by their login's address. A typed
  // "Ana@Example.com" kept as typed never matched its own log rows.
  const email = typeof body.email === "string" ? normalizeEmail(body.email) : null;

  if (email === null || !/^\S+@\S+\.\S+$/.test(email)) {
    return await apiError("apiErr.email", 400);
  }
  if (!role || !ROLES.includes(role)) {
    return await apiError("apiErr.pickRole", 400);
  }

  // Every invited login is a seat, whatever its role. One pool for the team
  // rather than a quota per role: an owner who needs a fourth waiter should
  // not be told they have two kitchen seats free. Support is the one
  // exception, with seats of its own.
  // Support logins have their own seats (plan_limits.max_support), so each
  // pool is counted on its own.
  const seatsUsed = await seatsTaken(actor.restaurantId, role === "support");
  const frozen = await frozenBlocks(actor.restaurantId);
  if (frozen) return frozen;

  // A role the tier has no screen for is refused before the seats are
  // counted: "Caja has no kitchen board" is the answer to a cook, and "you
  // are out of seats" would send the owner to buy a seat for a login that
  // still could not sign in to anything.
  const roleRefused = await roleBlocks(actor.restaurantId, role);
  if (roleRefused) return roleRefused;

  const noSeat = role === "support"
    ? await supportSeatBlocks(actor.restaurantId, seatsUsed)
    : await seatBlocks(actor.restaurantId, seatsUsed);
  if (noSeat) return noSeat;

  const refused = await inviteStaff(actor, email, role, siteOrigin(req), requestLocale(req));
  if (refused) return refused;

  await logUserChange(actor.restaurantId, actor.email, "created", role, email);
  return NextResponse.json({ ok: true });
}

// PATCH /api/staff — an owner changes a member's role.
export async function PATCH(req: NextRequest) {
  const body = await jsonBody<{ id?: string; role?: string }>(req);
  if (!body) return await apiError("apiErr.invalidRequest", 400);
  const { id, role } = body;
  if (!id || !role || !ROLES.includes(role)) {
    return await apiError("apiErr.invalidRequest", 400);
  }

  const actor = await actingOwner();
  if (!actor) return await apiError("apiErr.forbidden", 403);

  const admin = createAdminClient();
  const { data: member } = await admin
    .from("staff")
    .select("id, role, restaurant_id")
    .eq("id", id)
    .single();
  if (!member || member.restaurant_id !== actor.restaurantId) {
    return await apiError("apiErr.notFound", 404);
  }
  if (member.role === role) return NextResponse.json({ ok: true });
  // A locked subscription freezes the team the same way it freezes invitations
  // (security sweep 2026-11-24): no promotions, co-owners included.
  const frozen = await frozenBlocks(actor.restaurantId);
  if (frozen) return frozen;
  const roleRefused = await roleBlocks(actor.restaurantId, role);
  if (roleRefused) return roleRefused;
  // Moving into or out of Support moves the login to the other pool of
  // seats; the trigger refuses a full pool, and this says why first.
  if ((role === "support") !== (member.role === "support")) {
    const used = await seatsTaken(actor.restaurantId, role === "support");
    const noSeat = role === "support"
      ? await supportSeatBlocks(actor.restaurantId, used)
      : await seatBlocks(actor.restaurantId, used);
    if (noSeat) return noSeat;
  }

  const { data: change, error } = await admin.rpc("change_staff_role_v1", {
    p_restaurant: actor.restaurantId, p_actor: actor.userId, p_member: member.id, p_role: role,
  });
  if (isStaffOwnerCap(error)) return await staffOwnerCapResponse();
  const seatRefusal = staffSeatWriteRefusal(error);
  if (seatRefusal) return await seatRefusal;
  if (change?.outcome === "forbidden") return await apiError("apiErr.forbidden", 403);
  if (change?.outcome === "not_found") return await apiError("apiErr.notFound", 404);
  if (error || change?.outcome !== "updated") return await apiError("apiErr.staffRole", 500);

  await logUserChange(actor.restaurantId, actor.email, "updated", role, change.email);
  return NextResponse.json({ ok: true });
}

// GET /api/staff?removal=<id> — what removing this member could leave behind:
// whether the restaurant has a printer link, and how many customer-account
// links they opened. The owner's removal dialog offers to reset them.
export async function GET(req: NextRequest) {
  const id = req.nextUrl.searchParams.get("removal");
  if (!id) return await apiError("apiErr.invalidRequest", 400);
  const actor = await actingOwner();
  if (!actor) return await apiError("apiErr.forbidden", 403);
  const admin = createAdminClient();
  const [{ data: member, error: memberError }, { data: restaurant, error: restaurantError }] = await Promise.all([
    admin.from("staff").select("email, role, restaurant_id").eq("id", id).maybeSingle(),
    admin.from("restaurants").select("print_token").eq("id", actor.restaurantId).maybeSingle(),
  ]);
  if (memberError || restaurantError || !restaurant) return await apiError("apiErr.generic", 503);
  if (!member || member.restaurant_id !== actor.restaurantId) return await apiError("apiErr.notFound", 404);
  try {
    const opened = await accountsOpenedBy(actor.restaurantId, member.email as string);
    return NextResponse.json({ printer: Boolean(restaurant?.print_token), accountsOpened: opened.length, role: member.role });
  } catch {
    return await apiError("apiErr.generic", 503);
  }
}

// DELETE /api/staff — an owner removes a login entirely (the staff row
// cascades away with the auth user). Optionally it also resets what the person
// may have copied (security sweep 2026-11-24): the printer's link, and the
// links of the customer accounts they opened. The new values come back once.
export async function DELETE(req: NextRequest) {
  const body = await jsonBody<{ id?: string; resetPrinter?: unknown; resetAccounts?: unknown }>(req);
  if (!body) return await apiError("apiErr.invalidRequest", 400);
  const { id } = body;
  if (!id) return await apiError("apiErr.invalidRequest", 400);
  if ((body.resetPrinter !== undefined && typeof body.resetPrinter !== "boolean")
    || (body.resetAccounts !== undefined && typeof body.resetAccounts !== "boolean")) {
    return await apiError("apiErr.invalidRequest", 400);
  }

  const actor = await actingOwner();
  if (!actor) return await apiError("apiErr.forbidden", 403);

  const admin = createAdminClient();
  const { data: member } = await admin
    .from("staff")
    .select("id, email, restaurant_id")
    .eq("id", id)
    .single();
  if (!member || member.restaurant_id !== actor.restaurantId) {
    return await apiError("apiErr.notFound", 404);
  }

  // Read before the login goes: the log rows stay, but read them while the
  // removal is still the owner's decision.
  let opened: string[] = [];
  if (body.resetAccounts === true) {
    try { opened = await accountsOpenedBy(actor.restaurantId, member.email); }
    catch { return await apiError("apiErr.generic", 503); }
  }

  const { data: removal, error } = await admin.rpc("remove_staff_login_v1", {
    p_restaurant: actor.restaurantId, p_actor: actor.userId, p_member: member.id,
  });
  if (removal?.outcome === "forbidden") return await apiError("apiErr.forbidden", 403);
  if (removal?.outcome === "not_found") return await apiError("apiErr.notFound", 404);
  if (error || removal?.outcome !== "removed") return await apiError("apiErr.loginRemove", 500);

  await logUserChange(actor.restaurantId, actor.email, "deleted", removal.role, removal.email);
  // The login is gone either way; a reset that fails is reported, not undone.
  const printerToken = body.resetPrinter === true ? await rotatePrintToken(actor.restaurantId, actor.email) : null;
  const accounts = opened.length ? await rotateAccountCodes(actor.restaurantId, opened, actor.email).catch(() => null) : [];
  return NextResponse.json({
    ok: true,
    ...(body.resetPrinter === true ? { printerToken, printerReset: printerToken !== null } : {}),
    ...(body.resetAccounts === true ? { accounts: accounts ?? [], accountsReset: accounts !== null } : {}),
  });
}

/**
 * A role this restaurant's tier has no screen for — a cook or a waiter on
 * Caja — refused with the tier that has one, the same list the team screen
 * offers (`assignableRoles`).
 */
/** The logins already in one pool of seats: Support's, or the team's. */
async function seatsTaken(restaurantId: string, support: boolean): Promise<number> {
  const q = createAdminClient().from("staff").select("id", { count: "exact", head: true })
    .eq("restaurant_id", restaurantId);
  const { count } = await (support ? q.eq("role", "support") : q.neq("role", "support"));
  return count ?? 0;
}

async function roleBlocks(restaurantId: string, role: string): Promise<NextResponse | null> {
  const plan = await getPlan(restaurantId);
  if (assignableRoles(plan?.limits).includes(role as TeamRole)) return null;
  const unlocks = cheapestWith(await allPlans(), "kitchenBoard", plan?.limits);
  return await apiError("plan.needs.kitchenBoard", 403, { plan: planLabel(unlocks?.plan ?? "servicio") });
}
