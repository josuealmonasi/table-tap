import type { NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { pendingPlatformAdmin } from "@/lib/admin";

/**
 * The 403 an admin route answers when `getPlatformAdmin()` is null. An admin
 * held at the two-step page (code not entered, or not enrolled while
 * `ADMIN_MFA_REQUIRED=1`) is told why and where to go; anyone else gets the
 * plain refusal, which says nothing about who the admins are.
 */
export async function adminForbidden(): Promise<NextResponse> {
  return apiError((await pendingPlatformAdmin()) ? "apiErr.adminMfaRequired" : "apiErr.forbidden", 403);
}
