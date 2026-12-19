import { after, NextResponse, type NextRequest } from "next/server";
import { apiError } from "@/lib/api-error";
import { jsonBody } from "@/lib/json-body";
import { isValidEmail, normalizeEmail } from "@/lib/email";
import { clientKey, isRateLimited } from "@/lib/rate-limit";
import { newSignupToken, signupHash, type PendingSignup } from "@/lib/pending-signup";
import { resendLegacySignupConfirmation, sendSignupMail } from "@/lib/signup-confirmation";
import { isSignupMailCapped } from "@/lib/signup-mail-ceiling";
import { createAdminClient } from "@/lib/supabase/admin";
import { RESEND_COOLDOWN_SECONDS } from "@/lib/resend-cooldown";

export const runtime = "nodejs";

/** Resending never changes a password, a restaurant or an existing trial. */
export async function POST(req: NextRequest): Promise<NextResponse> {
  if (await isRateLimited(`signup-resend:${clientKey(req)}`, 5, 60, "refuse")) return await apiError("apiErr.tooManyAttempts", 429);
  const body = await jsonBody<{ email?: unknown }>(req);
  if (typeof body?.email !== "string" || !isValidEmail(body.email)) return await apiError("apiErr.signupFields", 400);
  const email = normalizeEmail(body.email);
  // One link per address a minute, whoever asks: the screen counts the same
  // minute down, so its button never offers a send this refuses.
  if (await isRateLimited(`signup-resend-email:${signupHash(email)}`, 1, RESEND_COOLDOWN_SECONDS, "refuse")) {
    return await apiError("apiErr.tooManyWait", 429);
  }

  after(async () => {
    try {
      await resendIfEligible(req, email);
    } catch {
      console.error("signup resend failed");
    }
  });
  return NextResponse.json({ ok: true });
}

async function resendIfEligible(req: NextRequest, email: string): Promise<void> {
  const admin = createAdminClient();
  const emailHash = signupHash(email);
  const { data: pending, error } = await admin.from("pending_signups").select("payload, expires_at")
    .eq("email_hash", emailHash).gt("expires_at", new Date().toISOString())
    .order("expires_at", { ascending: false }).limit(1).maybeSingle<Pick<PendingSignup, "payload" | "expires_at">>();
  if (error) {
    console.error("signup resend lookup failed", error.code);
    return;
  }
  if (!pending) {
    const { data: eligible, error: legacyError } = await admin.rpc("auth_mail_destination_v1", {
      p_email: email, p_kind: "legacy-signup",
    });
    if (legacyError) console.error("legacy signup lookup failed", legacyError.code);
    if (!legacyError && eligible === true && !await isSignupMailCapped(email)) {
      await resendLegacySignupConfirmation(req, email);
    }
    return;
  }
  if (await isSignupMailCapped(email)) return;

  // Keep the original deadline and leave earlier copies usable.
  const token = newSignupToken();
  const { error: insertError } = await admin.from("pending_signups").insert({
    email_hash: emailHash, token_hash: signupHash(token),
    payload: pending.payload, expires_at: pending.expires_at,
  });
  if (insertError) {
    console.error("signup resend preparation failed", insertError.code);
    return;
  }
  await sendSignupMail(req, email, pending.payload.locale, token);
}
