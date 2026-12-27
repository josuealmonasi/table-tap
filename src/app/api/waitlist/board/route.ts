import { NextRequest, NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { actingFrontOfHouse, actingStaff } from "@/lib/api-guard";
import { jsonBody } from "@/lib/json-body";
import { SETTLES } from "@/lib/membership";
import { pageOrigin } from "@/lib/page-origin";
import { createAdminClient } from "@/lib/supabase/admin";
import { cleanPartySize, cleanWaitlistName } from "@/lib/waitlist";
import { readWaitlistBoard, waitlistOpen, waitlistQr } from "@/lib/waitlist-server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const valid = (id: unknown): id is string => typeof id === "string" && UUID.test(id);

/** The whole team shows the QR; who waits is the floor's, and not the kitchen's. */
export async function GET(): Promise<NextResponse> {
  const actor = await actingStaff();
  if (!actor) return await apiError("apiErr.forbidden", 403);
  try {
    const open = await waitlistOpen(actor.restaurantId);
    const [qr, board] = await Promise.all([
      open ? waitlistQr(actor.restaurantId, await pageOrigin()) : null,
      SETTLES(actor.role) ? readWaitlistBoard(actor.restaurantId) : null,
    ]);
    return NextResponse.json({ open, qr, board }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("waitlist board not read:", error);
    return await apiError("apiErr.waitlistRead", 503);
  }
}

/** Writes down a group that has no phone to scan with. */
export async function POST(req: NextRequest): Promise<NextResponse> {
  const actor = await actingFrontOfHouse();
  if (!actor) return await apiError("apiErr.forbidden", 403);
  const body = await jsonBody<{ name?: unknown; party?: unknown }>(req);
  const name = cleanWaitlistName(body?.name);
  if (!name) return await apiError("apiErr.waitlistName", 400);
  const party = cleanPartySize(body?.party);
  if (party === null) return await apiError("apiErr.waitlistParty", 400);
  const { data, error } = await createAdminClient().rpc("join_waitlist_v1", {
    p_restaurant: actor.restaurantId, p_hash: null, p_name: name, p_party: party, p_key: null, p_staff: actor.email,
  });
  const outcome = error ? null : (data as { outcome?: string; id?: string } | null)?.outcome;
  if (outcome === "closed") return await apiError("apiErr.waitlistClosed", 409);
  if (outcome === "full") return await apiError("apiErr.waitlistFull", 409);
  if (outcome !== "joined") return await apiError("apiErr.waitlistSave", 503);
  return NextResponse.json({ ok: true, id: (data as { id: string }).id });
}

const REFUSED: Record<string, string> = {
  table: "apiErr.tableNotFound", gone: "apiErr.waitlistGone", held: "apiErr.waitlistHeld", busy: "apiErr.waitlistBusy",
};

/** Calls a group to a table (`seat: false`) or sits it down, which opens ordering on its phone. */
export async function PATCH(req: NextRequest): Promise<NextResponse> {
  const actor = await actingFrontOfHouse();
  if (!actor) return await apiError("apiErr.forbidden", 403);
  const body = await jsonBody<{ entryId?: unknown; tableId?: unknown; seat?: unknown }>(req);
  if (!valid(body?.entryId) || !valid(body?.tableId) || typeof body?.seat !== "boolean") {
    return await apiError("apiErr.invalidRequest", 400);
  }
  const { data, error } = await createAdminClient().rpc("place_waitlist_v1", {
    p_restaurant: actor.restaurantId, p_entry: body.entryId, p_table: body.tableId, p_seat: body.seat, p_staff: actor.email,
  });
  if (error) {
    console.error("waitlist place failed:", error.message);
    return await apiError("apiErr.waitlistSave", 503);
  }
  if (typeof data === "string" && REFUSED[data]) return await apiError(REFUSED[data], 409);
  if (data !== "ok") return await apiError("apiErr.waitlistSave", 503);
  return NextResponse.json({ ok: true });
}

/** Takes a group off the list: it never came to its table, or it should not be there. */
export async function DELETE(req: NextRequest): Promise<NextResponse> {
  const actor = await actingFrontOfHouse();
  if (!actor) return await apiError("apiErr.forbidden", 403);
  const body = await jsonBody<{ entryId?: unknown; outcome?: unknown }>(req);
  if (!valid(body?.entryId) || (body?.outcome !== "no_show" && body?.outcome !== "removed")) {
    return await apiError("apiErr.invalidRequest", 400);
  }
  const { data, error } = await createAdminClient().rpc("close_waitlist_v1", {
    p_restaurant: actor.restaurantId, p_hash: null, p_entry: body.entryId, p_outcome: body.outcome, p_staff: actor.email,
  });
  if (error) {
    console.error("waitlist close failed:", error.message);
    return await apiError("apiErr.waitlistSave", 503);
  }
  if (!data) return await apiError("apiErr.waitlistGone", 409);
  return NextResponse.json({ ok: true });
}
