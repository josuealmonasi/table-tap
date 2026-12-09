import { createHmac } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { apiError } from "@/lib/api-error";
import { jsonBody } from "@/lib/json-body";
import { actingFrontOfHouse } from "@/lib/api-guard";
import { MANAGES } from "@/lib/membership";
import { clientKey, isRateLimited, isRoomLimited } from "@/lib/rate-limit";
import { createAdminClient } from "@/lib/supabase/admin";
import { normalizeCode } from "@/lib/loyalty/code";
import { cardEmailPending, emailForRole, normalizeEmail, setCardEmail } from "@/lib/loyalty/card-email";
import { sendCardEmailConfirmation } from "@/lib/loyalty/card-email-confirmation";
import { hashOwnerSecret, matchesOwnerSecret, readOwnerSecret } from "@/lib/loyalty/owner-secret";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Diner address changes per hour from one network address, across every card. */
const DINER_LINKS_PER_ADDRESS = 20;

/** Staff only: masked for the floor, full for owner and manager. */
async function readEmail(req: NextRequest, code: string | null) {
  if (await isRoomLimited(req, "card-email-read", 60)) return await apiError("apiErr.tooManyRequests", 429);
  const actor = await actingFrontOfHouse();
  if (!actor) return await apiError("apiErr.forbidden", 403);
  if (!code) return await apiError("rewards.invalid", 400);
  const { data, error } = await createAdminClient().from("loyalty_cards").select("email, pending_email_expires_at")
    .eq("restaurant_id", actor.restaurantId).eq("code", code).maybeSingle();
  if (error) return await apiError("apiErr.generic", 503);
  if (!data) return await apiError("apiErr.loyaltyNotHere", 404);
  return NextResponse.json({ email: emailForRole(data.email, MANAGES(actor.role)), pending: cardEmailPending(data.pending_email_expires_at) });
}

/**
 * POST { action: "read", code } reads the address. POST { code, email, consent }
 * links, replaces or removes it for staff or the phone holding its secret.
 */
export async function POST(req: NextRequest) {
  const body = await jsonBody<{ action?: unknown; code?: unknown; email?: unknown; consent?: unknown }>(req);
  const code = normalizeCode(typeof body?.code === "string" ? body.code : "");
  if (body?.action === "read") return readEmail(req, code);
  const removing = body?.email === null || body?.email === "";
  if (await isRoomLimited(req, "card-email", 20, 60, removing ? "allow" : "refuse")) {
    return await apiError("apiErr.tooManyRequests", 429);
  }
  if (!body || !code) return await apiError("rewards.invalid", 400);
  const email = removing ? null : normalizeEmail(body.email);
  if (!removing && !email) return await apiError("cardEmail.invalid", 400);
  if (email && body.consent !== true) return await apiError("cardEmail.consentNeeded", 400);
  try {
    const actor = await actingFrontOfHouse();
    const secret = actor ? null : readOwnerSecret(req, code);
    if (!actor) {
      if (!secret) return await apiError("cardEmail.ownerRequired", 403);
      const { data, error } = await createAdminClient().from("loyalty_cards").select("owner_secret_hash").eq("code", code).maybeSingle();
      if (error) return await apiError("apiErr.generic", 503);
      if (!data) return await apiError("apiErr.loyaltyNotHere", 404);
      if (!matchesOwnerSecret(secret, data.owner_secret_hash)) return await apiError("cardEmail.ownerRequired", 403);
      // Only linking uses these hourly allowances. Authorization comes first
      // so a person with the printed code cannot spend the owner's allowance.
      if (!removing && await linkLimited(req, code)) {
        return await apiError("apiErr.tooManyRequests", 429);
      }
    }
    const result = await setCardEmail(code, email, actor
      ? { restaurantId: actor.restaurantId, actor: actor.email }
      : { ownerHash: hashOwnerSecret(secret!) });
    if (result.outcome === "unknown") return await apiError("apiErr.loyaltyNotHere", 404);
    if (result.outcome === "forbidden") return await apiError("cardEmail.ownerRequired", 403);
    if (result.outcome === "submitted" && email) {
      await sendCardEmailConfirmation(req, email, result.token);
    }
    if (result.outcome === "saved") {
      return NextResponse.json({ outcome: "saved", email: emailForRole(result.email, Boolean(actor && MANAGES(actor.role))) });
    }
    return NextResponse.json({ outcome: result.outcome === "removed" ? "removed" : "submitted" });
  } catch {
    return await apiError("apiErr.generic", 503);
  }
}

async function linkLimited(req: NextRequest, code: string): Promise<boolean> {
  const secret = process.env.SUPABASE_SECRET_KEY;
  if (!secret) return true;
  const key = createHmac("sha256", secret).update(`card-email|${code}`).digest("hex");
  return await isRateLimited(`card-email:${key}`, 5, 3600, "refuse")
    || await isRateLimited(`card-email-diner:${clientKey(req)}`, DINER_LINKS_PER_ADDRESS, 3600, "refuse");
}
