import { NextRequest, NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { cardCaller, PRIVATE } from "@/lib/saldo/card-route";
import { findLostAccount } from "@/lib/saldo/card-requests";
import { createAdminClient } from "@/lib/supabase/admin";

export const runtime = "nodejs";

// POST /api/saldo/card/find { proof: "folio" | "terminal" | "code", value }
//
// The balance of a customer whose card is lost, found by what they still have:
// a top-up's receipt number or terminal voucher. A POST, so a code never rides
// in a URL.
export async function POST(req: NextRequest) {
  const entry = await cardCaller(req, "find");
  if ("refused" in entry) return entry.refused;
  const { restaurantId, body } = entry.caller;
  const { proof } = body;
  const value = typeof body.value === "string" ? body.value.trim() : "";
  if ((proof !== "folio" && proof !== "terminal" && proof !== "code") || !value || value.length > 200) {
    return await apiError("apiErr.saldoCardProof", 400);
  }
  try {
    const account = await findLostAccount(createAdminClient(), restaurantId, proof, value);
    return account ? NextResponse.json(account, PRIVATE) : await apiError("apiErr.saldoCardNotFound", 404);
  } catch (error) {
    console.error("saldo lost card read failed", error);
    return await apiError("apiErr.generic", 500);
  }
}
