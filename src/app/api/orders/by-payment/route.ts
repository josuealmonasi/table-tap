import { NextResponse, type NextRequest } from "next/server";
import { actingFrontOfHouse } from "@/lib/api-guard";
import { apiError } from "@/lib/api-error";
import { paymentCodeRange } from "@/lib/order-code";
import { ordersForPaymentCode } from "@/lib/payment-code-orders";
import { isRateLimited } from "@/lib/rate-limit";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

/**
 * GET /api/orders/by-payment?code=PAY-XXXXXXXX — the orders a payment paid for.
 *
 * A split share or a part payment prints the payment's own code on its
 * receipt, and the search boxes (Cuentas, Pedidos history) only knew order
 * codes, so that receipt could not be found anywhere (owner report
 * 2026-12-01). `payments` is never readable from a browser, so the lookup is
 * here: scoped to the caller's restaurant, and answering with order ids only —
 * no amount, method or who took it.
 */
export async function GET(req: NextRequest): Promise<Response> {
  const actor = await actingFrontOfHouse();
  if (!actor) return await apiError("apiErr.forbidden", 403);
  const range = paymentCodeRange(req.nextUrl.searchParams.get("code") ?? "");
  if (!range) return await apiError("apiErr.invalidRequest", 400);
  if (await isRateLimited(`payment-code:${actor.restaurantId}:${actor.email}`, 30, 60, "refuse")) {
    return await apiError("apiErr.tooManyRequests", 429);
  }
  try {
    const orderIds = await ordersForPaymentCode(createAdminClient(), actor.restaurantId, range);
    return NextResponse.json({ orderIds }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (err) {
    console.error("payment code lookup failed", err);
    return await apiError("apiErr.ordersLoad", 500);
  }
}
