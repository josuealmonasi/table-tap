import type { NextRequest, NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { clientKey, isRateLimited } from "@/lib/rate-limit";
import { stockEmailLinkPost } from "@/lib/stock-email/link-route";

export const runtime = "nodejs";

export async function POST(req: NextRequest): Promise<NextResponse> {
  if (await isRateLimited(`stock-email-confirm:${clientKey(req)}`, 10, 60, "refuse")) return apiError("apiErr.tooManyWait", 429);
  return stockEmailLinkPost(req, "confirm");
}
