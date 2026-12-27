import { NextResponse, type NextRequest } from "next/server";
import { apiError } from "@/lib/api-error";
import { isRoomLimited } from "@/lib/rate-limit";
import { createAdminClient } from "@/lib/supabase/admin";
import { readWeeklyStopToken } from "@/lib/weekly-report-token";

export const runtime = "nodejs";

/** Opening the link only shows a button; this is that button, and a mail provider's own one. */
export async function POST(req: NextRequest) {
  if (await isRoomLimited(req, "digest-stop", 20)) return await apiError("apiErr.tooManyRequests", 429);
  const person = readWeeklyStopToken(req.nextUrl.searchParams.get("t"));
  if (!person) return await apiError("apiErr.invalidRequest", 400);
  const form = await req.formData().catch(() => null);
  const fromMailClient = form?.get("List-Unsubscribe") === "One-Click";
  if (!fromMailClient && form?.get("stopWeekly") !== "1") return await apiError("apiErr.invalidRequest", 400);
  const { data: stopped, error } = await createAdminClient().rpc("set_weekly_report_v1", {
    p_restaurant: person.restaurantId, p_user: person.userId, p_enabled: false,
  });
  if (error) return await apiError("apiErr.generic", 503);
  if (!stopped) return await apiError("apiErr.invalidRequest", 400);
  if (fromMailClient) return NextResponse.json({ ok: true });
  return NextResponse.redirect(new URL(`/weekly-report/stop?stopped=1&lang=${person.locale}`, req.url), 303);
}
