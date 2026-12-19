import { NextResponse, type NextRequest } from "next/server";
import { apiError } from "@/lib/api-error";
import { authErrorKey } from "@/lib/auth-error";
import { jsonBody } from "@/lib/json-body";
import { passwordTooShort } from "@/lib/password";
import { matchesPasswordResetBinding } from "@/lib/password-reset-binding";
import { clientKey, isRateLimited } from "@/lib/rate-limit";
import { sameSitePost } from "@/lib/same-site-post";
import { createClient } from "@/lib/supabase/server";

export const runtime = "nodejs";

export async function POST(req: NextRequest): Promise<NextResponse> {
  if (!sameSitePost(req, req.nextUrl.origin)) return await apiError("apiErr.invalidRequest", 403);
  if (await isRateLimited(`password-reset-confirm:${clientKey(req)}`, 5, 60, "refuse")) {
    return await apiError("apiErr.tooManyAttempts", 429);
  }
  const body = await jsonBody<{ binding?: unknown; password?: unknown }>(req);
  if (typeof body?.password !== "string" || passwordTooShort(body.password)) {
    return await apiError("apiErr.password8", 400);
  }

  // Both operations use this request's cookie snapshot. A browser auth client
  // could read a different tab's session between the check and the write.
  const { auth } = await createClient();
  const { data } = await auth.getClaims();
  if (!matchesPasswordResetBinding(body.binding, data?.claims)) {
    return await apiError("auth.linkInvalid", 410);
  }

  const { error } = await auth.updateUser({ password: body.password });
  if (error) {
    const key = authErrorKey(error) ?? "auth.unavailable";
    return await apiError(key, key === "auth.linkInvalid" ? 410 : (error.status ?? 503));
  }
  return NextResponse.json({ ok: true });
}
