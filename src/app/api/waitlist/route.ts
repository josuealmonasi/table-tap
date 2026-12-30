import { NextRequest, NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { jsonBody } from "@/lib/json-body";
import { perMinute } from "@/lib/poll";
import { clientKey, forTheRoom, isRateLimited } from "@/lib/rate-limit";
import { createAdminClient } from "@/lib/supabase/admin";
import { hashMemberToken, keepMemberToken, memberHash, memberToken, newMemberToken } from "@/lib/table-member-cookie";
import { cleanPartySize, cleanWaitlistName, WAITLIST_KEY, WAITLIST_POLL_MS } from "@/lib/waitlist";
import { readWaitlistPlace, waitlistPhoneSeconds, waitlistOpen } from "@/lib/waitlist-server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const valid = (id: unknown): id is string => typeof id === "string" && UUID.test(id);
/** Our own fetches send JSON; a form on another site cannot. */
const isJson = (req: NextRequest): boolean =>
  req.headers.get("content-type")?.split(";")[0].trim().toLowerCase() === "application/json";
interface Body { restaurantId?: unknown; name?: unknown; party?: unknown; key?: unknown }

/** This phone's place in line. It never answers about anybody else. */
export async function GET(req: NextRequest): Promise<NextResponse> {
  if (await isRateLimited(`waitlist:${clientKey(req)}`, forTheRoom(perMinute(WAITLIST_POLL_MS)), 60)) {
    return await apiError("apiErr.tooManyRequests", 429);
  }
  const restaurantId = req.nextUrl.searchParams.get("restaurantId");
  if (!valid(restaurantId)) return await apiError("apiErr.invalidRequest", 400);
  try {
    const [open, place, everySeconds] = await Promise.all([
      waitlistOpen(restaurantId), readWaitlistPlace(restaurantId, memberHash(req)), waitlistPhoneSeconds(restaurantId),
    ]);
    return NextResponse.json({ open, place, everySeconds }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("waitlist place not read:", error);
    return await apiError("apiErr.waitlistRead", 503);
  }
}

/** Joins with the key the QR carried. A phone already in line keeps its place. */
export async function POST(req: NextRequest): Promise<NextResponse> {
  if (!isJson(req)) return await apiError("apiErr.invalidRequest", 400);
  if (await isRateLimited(`waitlist-join:${clientKey(req)}`, 30, 600, "refuse")) {
    return await apiError("apiErr.tooManyRequests", 429);
  }
  const body = await jsonBody<Body>(req);
  if (!valid(body?.restaurantId)) return await apiError("apiErr.invalidRequest", 400);
  const { restaurantId } = body;
  const name = cleanWaitlistName(body.name);
  if (!name) return await apiError("apiErr.waitlistName", 400);
  const party = cleanPartySize(body.party);
  if (party === null) return await apiError("apiErr.waitlistParty", 400);
  const key = typeof body.key === "string" && WAITLIST_KEY.test(body.key) ? body.key : null;
  const token = memberToken(req) ?? newMemberToken();
  const hash = hashMemberToken(token);
  const { data, error } = await createAdminClient().rpc("join_waitlist_v1", {
    p_restaurant: restaurantId, p_hash: hash, p_name: name, p_party: party, p_key: key, p_staff: null,
  });
  if (error) {
    console.error("waitlist join failed:", error.message);
    return await apiError("apiErr.waitlistJoin", 503);
  }
  const outcome = (data as { outcome?: string } | null)?.outcome;
  if (outcome === "closed") return await apiError("apiErr.waitlistClosed", 409);
  if (outcome === "key") return await apiError("apiErr.waitlistKey", 409);
  if (outcome === "full") return await apiError("apiErr.waitlistFull", 409);
  if (outcome !== "joined") return await apiError("apiErr.waitlistJoin", 503);
  // Joined either way: a place that cannot be read now is read by the next poll.
  const place = await readWaitlistPlace(restaurantId, hash).catch(() => null);
  return keepMemberToken(NextResponse.json({ open: true, place }), token);
}

/** The group leaves the line by itself. Leaving twice is still having left. */
export async function DELETE(req: NextRequest): Promise<NextResponse> {
  if (!isJson(req)) return await apiError("apiErr.invalidRequest", 400);
  if (await isRateLimited(`waitlist-leave:${clientKey(req)}`, forTheRoom(2), 60)) {
    return await apiError("apiErr.tooManyRequests", 429);
  }
  const body = await jsonBody<Body>(req);
  const hash = memberHash(req);
  if (!valid(body?.restaurantId) || !hash) return await apiError("apiErr.invalidRequest", 400);
  const { error } = await createAdminClient().rpc("close_waitlist_v1", {
    p_restaurant: body.restaurantId, p_hash: hash, p_entry: null, p_outcome: "left", p_staff: null,
  });
  if (error) {
    console.error("waitlist leave failed:", error.message);
    return await apiError("apiErr.waitlistSave", 503);
  }
  return NextResponse.json({ ok: true });
}
