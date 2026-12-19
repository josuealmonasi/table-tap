import { NextResponse, type NextRequest } from "next/server";
import { apiError } from "@/lib/api-error";
import { actingManagerWithRestaurant } from "@/lib/api-guard";
import { DEFAULT_TIME_ZONE } from "@/lib/open-menus";
import { isRateLimited } from "@/lib/rate-limit";
import { monthRange, readSaldoBalanceReport, saldoReportCsv } from "@/lib/saldo/balance-report";
import { createAdminClient } from "@/lib/supabase/admin";

export const runtime = "nodejs";

// GET /api/saldo/report?month=2026-12
//
// The month's Saldo movements as a CSV for the accountant: what customers'
// balances were worth at the start, what moved each day, and what they were
// worth at the end. Owner and manager only.
export async function GET(req: NextRequest) {
  const found = await actingManagerWithRestaurant();
  if (!found) return await apiError("apiErr.forbidden", 403);
  const { actor, userId } = found;
  if (await isRateLimited(`saldo-report:${actor.restaurantId}:${userId}`, 30, 60, "refuse")) {
    return await apiError("apiErr.tooManyWait", 429);
  }
  const month = req.nextUrl.searchParams.get("month");
  const db = createAdminClient();
  const { data: restaurant, error } = await db.from("restaurants").select("timezone").eq("id", actor.restaurantId).maybeSingle();
  if (error || !restaurant) return await apiError("apiErr.generic", 500);
  const range = monthRange(month, new Date(), restaurant.timezone ?? DEFAULT_TIME_ZONE);
  if (!range) return await apiError("apiErr.saldoReportMonth", 400);
  try {
    const report = await readSaldoBalanceReport(db, actor.restaurantId, range.from, range.to);
    return new NextResponse(saldoReportCsv(report), { headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="saldo-${month}.csv"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    } });
  } catch (failure) {
    console.error("saldo report failed", failure);
    return await apiError("apiErr.generic", 500);
  }
}
