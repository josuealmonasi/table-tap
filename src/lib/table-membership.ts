import type { NextRequest } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { memberHash } from "@/lib/table-member-cookie";
import { billWindowStart } from "@/lib/table-bill";

export interface TableMember {
  id: string;
  sessionId: string;
  restaurantId: string;
  tableId: string;
  closed: boolean;
  /** Private order links from before phone credentials existed: payment only. */
  legacyOrderIds?: string[];
  provisional?: boolean;
  /** Approved membership on a sitting that still permits live actions. */
  live?: boolean;
}

const SITTING_FIELDS = "id, closed_at, opened_at, loyalty_card_id";
interface ScopedSitting { id: string; closed_at: string | null; opened_at: string; loyalty_card_id: string | null }

export interface JoinState {
  provisional?: boolean;
  status: "empty" | "pending" | "approved" | "rejected" | "full" | "invalidCode";
  sessionId: string | null;
  diner: string | null;
}

export type AdmissionStatus = JoinState | { status: "join" };

export async function readTableAdmission(restaurantId: string, tableId: string, hash: string | null): Promise<AdmissionStatus | null> {
  const { data, error } = await createAdminClient().rpc("read_table_admission_v1", {
    p_restaurant: restaurantId, p_table: tableId, p_hash: hash,
  });
  if (error) throw new Error("Could not check admission");
  return data as AdmissionStatus | null;
}

/**
 * Only ordering opens a sitting; merely reading the menu never occupies it.
 * `firstApproved` is whether the phone that opens an empty table is let in
 * without staff: only when its order is paid up front. A pay-later order from
 * a saved photo of the QR would otherwise send unpaid food to the kitchen
 * from anywhere (security sweep 2026-11-24).
 *
 * v3: a waiting phone keeps its slot only while it polls. One left unseen for
 * `PENDING_PHONE_MINUTES` is purged, so a copied QR cannot hold the five
 * slots of the queue for the rest of the sitting (Codex review bl40, finding 2).
 *
 * The first phone stays provisional until staff or its own paid checkout
 * vouches for it. A staff code can admit a phone without using a waiting slot.
 */
export async function requestTableMember(
  restaurantId: string, tableId: string, hash: string, open = false, firstApproved = true, codeHash: string | null = null,
): Promise<JoinState> {
  const { data, error } = await createAdminClient().rpc("request_table_member_v5", {
    p_restaurant: restaurantId, p_table: tableId, p_hash: hash, p_open: open, p_first_approved: firstApproved, p_code_hash: codeHash,
  });
  if (error || !data) throw new Error("Could not join the table");
  return data as JoinState;
}

/**
 * A table id and a self-chosen diner id prove nothing. Only this cookie's
 * approved row grants access, and only to the sitting named on that row.
 * Closed sittings remain readable for settling one's own food, never joining
 * the next party. New orders and approvals require the live sitting instead.
 */
export async function tableMember(
  req: NextRequest, restaurantId: string, tableId: string,
  sessionId?: string | null, historical = false, allowProvisional = false,
): Promise<TableMember | null> {
  return (await tableMemberWithSitting(req, restaurantId, tableId, sessionId, historical, allowProvisional))?.member ?? null;
}

export async function tableMemberWithSitting(
  req: NextRequest, restaurantId: string, tableId: string,
  sessionId?: string | null, historical = false, allowProvisional = false,
): Promise<{ member: TableMember; sitting: ScopedSitting } | null> {
  const hash = memberHash(req);
  if (!hash) return null;
  const db = createAdminClient();
  let query = db.from("table_sessions").select(SITTING_FIELDS)
    .eq("restaurant_id", restaurantId).eq("table_id", tableId);
  query = sessionId ? query.eq("id", sessionId) : query.is("closed_at", null);
  const { data: session, error } = await query.maybeSingle();
  if (error) throw new Error("Could not check the sitting");
  if (!session) return null;
  const live = !session.closed_at && !(Date.parse(session.opened_at) < billWindowStart().getTime());
  if (!live && !historical) return null;
  const member = await approvedTableMember(db, session.id, hash, allowProvisional);
  if (!member) return null;
  return { sitting: session, member: { id: member.id, sessionId: session.id, restaurantId, tableId,
    closed: Boolean(session.closed_at), provisional: Boolean(member.auto_approved), live } };
}

/** Check the credential for a sitting already loaded by the server. */
export async function approvedTableMember(
  db: ReturnType<typeof createAdminClient>, sessionId: string, hash: string, allowProvisional = false,
): Promise<{ id: string; auto_approved: boolean | null } | null> {
  const { data: member, error: memberError } = await db.from("table_session_members")
    .select("id, status, auto_approved").eq("session_id", sessionId).eq("token_hash", hash).maybeSingle();
  if (memberError) throw new Error("Could not check table membership");
  if (member?.status !== "approved" || (member.auto_approved && !allowProvisional)) return null;
  return member;
}

/**
 * The table's sitting, if a party is eating at it now. Asked by the table page
 * and the visit card route alike, so the two cannot disagree about whether a
 * phone is arriving at an empty table or at somebody else's meal.
 */
export async function openSittingAt(restaurantId: string, tableId: string): Promise<string | null> {
  return (await openTableSitting(restaurantId, tableId))?.id ?? null;
}

export async function openTableSitting(restaurantId: string, tableId: string): Promise<ScopedSitting | null> {
  const { data, error } = await createAdminClient().from("table_sessions").select(SITTING_FIELDS)
    .eq("restaurant_id", restaurantId).eq("table_id", tableId).is("closed_at", null)
    .gte("opened_at", billWindowStart().toISOString())
    .limit(1).maybeSingle();
  if (error) throw new Error("Could not check the table");
  return data;
}
