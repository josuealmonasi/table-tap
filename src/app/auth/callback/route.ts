import { NextRequest, NextResponse } from "next/server";
import type { EmailOtpType } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";
import { sameSitePost } from "@/lib/same-site-post";
import { authConfirmRedirect } from "@/lib/auth-confirm-redirect";
import { redeemStaffInvite } from "@/lib/staff-invite-link";
import { passwordResetBinding } from "@/lib/password-reset-binding";

export const runtime = "nodejs";

const TYPES = new Set<EmailOtpType>(["signup", "invite", "recovery", "email_change", "email", "magiclink"]);

// Where Supabase auth email links land (password reset, signup, invite). It
// turns the one-time token into a real session cookie, then sends the user on
// to `next`. Handles both the PKCE `code` flow and the `token_hash` flow.
//
// Older email links point here directly. Send them to the same confirmation
// form as the current templates so mail scanners cannot spend their tokens.
async function confirm(
  origin: string,
  params: { get(name: string): string | null },
  method: "GET" | "POST",
): Promise<NextResponse> {
  const code = params.get("code");
  const tokenHash = params.get("token_hash");
  const rawType = params.get("type");
  if (rawType === "staff_invite") {
    const session = method === "POST" && tokenHash ? await redeemStaffInvite(tokenHash) : null;
    const saved = session && await (await createClient()).auth.setSession({
      access_token: session.access_token, refresh_token: session.refresh_token,
    });
    return NextResponse.redirect(`${origin}${saved && !saved.error ? "/reset-password" : "/forgot-password?error=expired"}`, 303);
  }
  const type = rawType && TYPES.has(rawType as EmailOtpType) ? rawType as EmailOtpType : null;

  // Only ever redirect to our own paths — never an attacker-supplied URL.
  const rawNext = params.get("next") ?? "/dashboard";
  const next = rawNext.startsWith("/") && !rawNext.startsWith("//") ? rawNext : "/dashboard";

  if (method === "GET" && !code && tokenHash && type) {
    const page = new URL("/auth/confirm", origin);
    page.searchParams.set("next", next);
    const lang = params.get("lang");
    if (lang !== null) page.searchParams.set("lang", lang);
    return authConfirmRedirect(page, tokenHash, type, 303);
  }

  const supabase = await createClient();
  const verified = code ? await supabase.auth.exchangeCodeForSession(code)
    : method === "POST" && tokenHash && type
      ? await supabase.auth.verifyOtp({ type, token_hash: tokenHash })
      : null;

  // 303: a POST must land on the next page as a GET.
  if (!verified || verified.error) {
    return NextResponse.redirect(`${origin}${next === "/signup/complete" || type === "signup"
      ? "/signup/verify?error=expired" : "/forgot-password?error=expired"}`, 303);
  }
  if (next === "/reset-password") {
    const accessToken = verified.data?.session?.access_token;
    if (!accessToken || (!code && type !== "recovery" && type !== "invite")) {
      return NextResponse.redirect(`${origin}/forgot-password?error=expired`, 303);
    }
    // Use the session returned by this link, even if another tab has signed in.
    const { data } = await supabase.auth.getClaims(accessToken);
    const binding = passwordResetBinding(data?.claims);
    if (!binding) return NextResponse.redirect(`${origin}/forgot-password?error=expired`, 303);
    return NextResponse.redirect(`${origin}${next}#binding=${binding}`, {
      status: 303,
      headers: { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
    });
  }
  return NextResponse.redirect(`${origin}${next}`, 303);
}

export async function GET(req: NextRequest) {
  const url = new URL(req.url);
  return await confirm(url.origin, url.searchParams, "GET");
}

export async function POST(req: NextRequest) {
  const origin = new URL(req.url).origin;
  if (!sameSitePost(req, origin)) return NextResponse.redirect(`${origin}/login`, 303);
  const form = await req.formData().catch(() => null);
  const get = (name: string) => { const v = form?.get(name); return typeof v === "string" ? v : null; };
  return await confirm(origin, { get }, "POST");
}
