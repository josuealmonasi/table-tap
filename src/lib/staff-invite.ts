import type { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { apiError } from "@/lib/api-error";
import { parsePlanLimit, planLimitText } from "@/lib/plan-error";
import { planLabel } from "@/lib/plan";
import { DEFAULT_LOCALE, messagesFor, type Locale } from "@/lib/i18n";
import { normalizeEmail } from "@/lib/email";
import { isStaffOwnerCap, staffOwnerCapResponse } from "@/lib/staff-owner-cap";
import { staffInviteMembership } from "@/lib/staff-invite-link";
import { sendMail } from "@/lib/mail";
import { escapeHtml } from "@/lib/html";

interface InvitingOwner {
  restaurantId: string;
  userId: string;
}

export async function inviteStaff(
  actor: InvitingOwner, typedEmail: string, role: string, origin: string, locale: Locale = DEFAULT_LOCALE,
): Promise<NextResponse | null> {
  const admin = createAdminClient();
  const { restaurantId, userId: actorId } = actor;
  // Auth and the activity log use lowercase addresses.
  const email = normalizeEmail(typedEmail);
  const { data: created, error: createError } = await admin.auth.admin.createUser({
    email, email_confirm: false, user_metadata: { locale },
    // staff_invite_restaurant binds the seat (reserve_staff_invite_v1);
    // staff_invite_reserved keeps stale-signup cleanup (#776) off this login.
    app_metadata: { staff_invite_restaurant: restaurantId, staff_invite_reserved: true },
  });
  if (createError || !created.user) return await inviteError(createError);

  const userId = created.user.id;
  const { data: reserved, error: staffError } = await admin.rpc("reserve_staff_invite_v1", {
    p_restaurant: restaurantId, p_actor: actorId, p_user: userId, p_email: email, p_role: role,
  });
  if (staffError || reserved !== "reserved") {
    await discardInvite(admin, restaurantId, userId);
    if (reserved === "forbidden") return await apiError("apiErr.forbidden", 403);
    if (isStaffOwnerCap(staffError)) return await staffOwnerCapResponse();
    const hit = parsePlanLimit(staffError?.message ?? "");
    if (hit) {
      const text = planLimitText(hit);
      return await apiError(text.key, 403, { ...text.vars, plan: planLabel(hit.plan) });
    }
    return await apiError("apiErr.staffAdd", 500);
  }

  let mailUnconfigured = false;
  try {
    // Recovery-link generation requires an existing login. Check its returned
    // identity too, in case the address changed hands after the seat was reserved.
    const { data, error } = await admin.auth.admin.generateLink({ type: "recovery", email });
    const tokenHash = data.properties?.hashed_token;
    if (!error && data.user?.id === userId && tokenHash
      && await staffInviteMembership(admin, userId) === restaurantId) {
      const url = new URL("/auth/confirm", origin);
      url.searchParams.set("next", "/reset-password");
      url.searchParams.set("lang", locale);
      url.hash = new URLSearchParams({ token_hash: `${userId}_${tokenHash}`, type: "staff_invite" }).toString();
      const copy = messagesFor(locale).authConfirm;
      const mail = await sendMail({
        to: email,
        subject: copy.title.invite,
        text: `${copy.body.invite}\n\n${copy.button.invite}: ${url.href}`,
        html: `<p>${escapeHtml(copy.body.invite)}</p><p><a href="${escapeHtml(url.href)}">${escapeHtml(copy.button.invite)}</a></p>`,
      });
      if (mail.sent) return null;
      mailUnconfigured = mail.reason === "unconfigured";
    }
  } catch {
    // Network and provider failures use the same reserved-login cleanup.
  }
  if (!await discardInvite(admin, restaurantId, userId)) return await apiError("apiErr.staffAdd", 500);
  return await apiError(mailUnconfigured ? "apiErr.inviteMailerOff" : "apiErr.inviteFailed", 400);
}

async function discardInvite(admin: ReturnType<typeof createAdminClient>, restaurantId: string, userId: string): Promise<boolean> {
  const { error } = await admin.rpc("discard_staff_invite_v1", { p_restaurant: restaurantId, p_user: userId });
  if (error) console.error("staff invite cleanup failed", error.message);
  return !error;
}

async function inviteError(error: { message: string } | null): Promise<NextResponse> {
  const raw = error?.message?.toLowerCase() ?? "";
  const already = raw.includes("already");
  const mailer = raw.includes("rate limit") || raw.includes("invalid");
  console.error("staff invite failed", error?.message);
  return await apiError(
    already ? "apiErr.emailHasAccount" : mailer ? "apiErr.inviteMailerOff" : "apiErr.inviteFailed",
    400,
  );
}
