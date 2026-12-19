import { NextRequest, NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { qrGrid } from "@/lib/loyalty/qr-grid";
import { cardCaller, PRIVATE } from "@/lib/saldo/card-route";
import { decideCardRequest, reissuedFace } from "@/lib/saldo/card-requests";
import { isUuid } from "@/lib/saldo/load-request";
import { cardRefusal } from "@/lib/saldo/route-refusal";
import { createAdminClient } from "@/lib/supabase/admin";

export const runtime = "nodejs";

// POST /api/saldo/card/decide { requestId, approve }
//
// The second person's answer. Approving a new card answers the card itself,
// to be handed to the customer; whoever approved it can ask again for 15
// minutes if the answer is lost. The code is never logged.
export async function POST(req: NextRequest) {
  const entry = await cardCaller(req, "decide");
  if ("refused" in entry) return entry.refused;
  const { restaurantId, userId, body } = entry.caller;
  if (!isUuid(body.requestId) || typeof body.approve !== "boolean") return await cardRefusal("card_request");
  const db = createAdminClient();
  const decided = await decideCardRequest(db, restaurantId, body.requestId, userId, body.approve);
  if (!decided.ok) return await cardRefusal(decided.refusal);
  const { action, status, card_id: cardId, code } = decided.data;
  if (!cardId || !code) return NextResponse.json({ action, status }, PRIVATE);
  try {
    const face = await reissuedFace(db, restaurantId, cardId, code, req.nextUrl.origin);
    return NextResponse.json({ action, status, face, qr: qrGrid(face.qrPayload) }, PRIVATE);
  } catch {
    // The card has changed already; the same request answers it again.
    console.error("saldo reissued card read failed");
    return await apiError("apiErr.saldoCardAgain", 500);
  }
}
