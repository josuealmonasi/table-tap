import { randomBytes } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { jsonBody } from "@/lib/json-body";
import { actingFrontOfHouse } from "@/lib/api-guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { memberHash, memberToken, newMemberToken, hashMemberToken, keepMemberToken } from "@/lib/table-member-cookie";
import { readTableAdmission, requestTableMember, tableMember, type JoinState } from "@/lib/table-membership";
import { pendingPhones, type PendingPhone } from "@/lib/table-member-requests";
import { tableOf } from "@/lib/table-guard";
import { clientKey, forTheRoom, isRateLimited, isRoomLimited, isTableLimited } from "@/lib/rate-limit";
import { MEMBER_POLL_MS, perMinute } from "@/lib/poll";
import { issueVisitPass } from "@/lib/loyalty/pass";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
interface Body { restaurantId?: string; tableId?: string; memberId?: string; approve?: boolean; code?: string }
const CODE = /^[0-9a-f]{12}$/i;
const valid = (id: unknown): id is string => typeof id === "string" && UUID.test(id);

async function admissionDetails(restaurantId: string, tableId: string, state: JoinState) {
  let pass = "";
  let pending: PendingPhone[] | null = [];
  if (state.status === "approved" && !state.provisional && state.sessionId) {
    pass = issueVisitPass(restaurantId, { table: tableId, session: state.sessionId });
    try { pending = await pendingPhones(restaurantId, state.sessionId); }
    catch { pending = null; } // Keep admission when the secondary list fails.
  }
  return { ...state, pass, pending };
}

/** Joining never opens a sitting. The first real checkout does that atomically. */
export async function POST(req: NextRequest): Promise<NextResponse> {
  // Browser forms cannot replace the HttpOnly credential with a fresh one
  // during a cross-site navigation; our own fetches send JSON.
  if (req.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    return await apiError("apiErr.invalidRequest", 400);
  }
  const redeeming = req.headers.get("x-table-admission") === "code";
  const bucket = redeeming ? "table-member-code" : "table-member";
  const limit = redeeming ? 10 : forTheRoom(perMinute(MEMBER_POLL_MS));
  if (await isRoomLimited(req, bucket, limit, 60, redeeming ? "refuse" : "allow")) {
    return await apiError("apiErr.tooManyRequests", 429);
  }
  const body = await jsonBody<Body>(req);
  const code = body?.code;
  if (redeeming ? typeof code !== "string" || !CODE.test(code) : code !== undefined) {
    return await apiError("join.invalidCode", 400);
  }
  if (!valid(body?.restaurantId) || !valid(body?.tableId)) return await apiError("apiErr.invalidRequest", 400);
  const { restaurantId, tableId } = body;
  if (!code && await isTableLimited(req, "table-member", tableId, limit)) {
    return await apiError("apiErr.tooManyRequests", 429);
  }
  if (!await tableOf(restaurantId, tableId)) return await apiError("apiErr.tableNotFound", 404);
  const token = memberToken(req) ?? newMemberToken();
  try {
    const state = code
      ? await requestTableMember(restaurantId, tableId, hashMemberToken(token), false, true, hashMemberToken(code.toLowerCase()))
      : await requestTableMember(restaurantId, tableId, hashMemberToken(token));
    if (state.status === "invalidCode") return await apiError("join.invalidCode", 409);
    if (state.status === "full") {
      return keepMemberToken(await apiError("apiErr.tableJoinFull", 429, undefined, { ...state }), token);
    }
    return keepMemberToken(NextResponse.json(await admissionDetails(restaurantId, tableId, state)), token);
  } catch {
    return await apiError("apiErr.ordersLoad", 503);
  }
}

/** The floor polls the same row of open requests; approved phones see only their sitting. */
export async function GET(req: NextRequest): Promise<NextResponse> {
  const restaurantId = req.nextUrl.searchParams.get("restaurantId");
  const tableId = req.nextUrl.searchParams.get("tableId");
  const wellFormed = valid(restaurantId) && (!tableId || valid(tableId));
  // The limiter is asked first, and only then who is calling. Asking both at
  // once saved a round trip per poll, but a caller already over the limit
  // still started a session check and two membership reads on every request:
  // the 429 capped the answers, not the load (security review 2026-11-17,
  // finding 2).
  if (await isRateLimited(`table-member-list:${clientKey(req)}`, forTheRoom(perMinute(MEMBER_POLL_MS)), 60)) {
    return await apiError("apiErr.tooManyRequests", 429);
  }
  if (!wellFormed) return await apiError("apiErr.invalidRequest", 400);
  try {
    if (req.nextUrl.searchParams.get("admission") === "1") {
      if (!tableId) return await apiError("apiErr.invalidRequest", 400);
      const state = await readTableAdmission(restaurantId, tableId, memberHash(req));
      if (!state) return await apiError("apiErr.tableNotFound", 404);
      return NextResponse.json(state.status === "join" ? state : await admissionDetails(restaurantId, tableId, state),
        { headers: { "Cache-Control": "no-store" } });
    }
    const member = tableId ? await tableMember(req, restaurantId, tableId) : null;
    if (member) return NextResponse.json({ pending: await pendingPhones(restaurantId, member.sessionId) });
    const actor = await actingFrontOfHouse();
    if (!actor || actor.restaurantId !== restaurantId) return await apiError("apiErr.forbidden", 403);
    return NextResponse.json({ pending: await pendingPhones(restaurantId) });
  } catch {
    return await apiError("apiErr.ordersLoad", 503);
  }
}

export async function PATCH(req: NextRequest): Promise<NextResponse> {
  if (req.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    return await apiError("apiErr.invalidRequest", 400);
  }
  if (await isRateLimited(`table-member-decide:${clientKey(req)}`, forTheRoom(20), 60)) {
    return await apiError("apiErr.tooManyRequests", 429);
  }
  const body = await jsonBody<Body>(req);
  if (!valid(body?.restaurantId) || !valid(body?.tableId) || !valid(body?.memberId) || typeof body?.approve !== "boolean") {
    return await apiError("apiErr.invalidRequest", 400);
  }
  const { restaurantId, tableId, memberId, approve } = body;
  try {
    const member = await tableMember(req, restaurantId, tableId);
    const actor = member ? null : await actingFrontOfHouse();
    if (!member && (!actor || actor.restaurantId !== restaurantId)) return await apiError("apiErr.forbidden", 403);
    const { data, error } = await createAdminClient().rpc("decide_table_member_v3", {
      p_member: memberId, p_restaurant: restaurantId, p_table: tableId, p_approve: approve,
      p_staff: actor?.email ?? null, p_hash: member ? memberHash(req) : null,
    });
    if (error) return await apiError("apiErr.generic", 503);
    if (!data) return await apiError("apiErr.requestGone", 409);
    return NextResponse.json({ ok: true });
  } catch {
    return await apiError("apiErr.generic", 503);
  }
}

/** Front of house can vouch for a phone even when no public queue place remains. */
export async function PUT(req: NextRequest): Promise<NextResponse> {
  if (req.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    return await apiError("apiErr.invalidRequest", 400);
  }
  const body = await jsonBody<Body>(req);
  if (!valid(body?.restaurantId) || !valid(body?.tableId)) return await apiError("apiErr.invalidRequest", 400);
  const actor = await actingFrontOfHouse();
  if (!actor || actor.restaurantId !== body.restaurantId) return await apiError("apiErr.forbidden", 403);
  if (await isRateLimited(`table-member-issue:${actor.restaurantId}:${body.tableId}`, 10, 60)) {
    return await apiError("apiErr.tooManyRequests", 429);
  }
  const code = randomBytes(6).toString("hex");
  const { data, error } = await createAdminClient().rpc("issue_table_admission_code_v1", {
    p_restaurant: actor.restaurantId, p_table: body.tableId, p_code_hash: hashMemberToken(code), p_staff: actor.email,
  });
  if (error) return await apiError("apiErr.generic", 503);
  if (!data) return await apiError("apiErr.sessionGone", 409);
  return NextResponse.json({ code: code.toUpperCase() }, { headers: { "Cache-Control": "no-store" } });
}
