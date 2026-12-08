import { billOrderSessionIds, readBillFlagOrders, type BillOrderSession } from "@/lib/bill-flag-orders";
import { dinerCheckoutOrders } from "@/lib/diner-checkout-orders";
import { ordersTipBase, splitTipPrincipal } from "@/lib/tip-base";
import { splitResumptions } from "@/lib/split-slots-resume";
import { splitSlots, splitFrozen } from "@/lib/split-slots-state";
import type { SplitSlot } from "@/lib/split-slots";
import { createAdminClient } from "@/lib/supabase/admin";
import { fetchTableBill } from "@/lib/bill-data";
import { tableBill } from "@/lib/table-bill";
import type { TableMember } from "@/lib/table-membership";
import { round2 } from "@/lib/money";
import type { Order } from "@/lib/types";

/**
 * The server's side of dividing a bill.
 *
 * SERVER-ONLY: every read here uses the secret key, because the only thing
 * identifying a diner is its approved membership, verified by the route from
 * the server-issued cookie. Nothing else a browser sends is believed: what
 * the table owes is always summed from the stored orders.
 */

export interface SplitState {
  modelVersion?: number; revision?: number; currency?: string; frozen?: boolean; slots?: SplitSlot[];
  resumptions?: import("@/lib/split-slots").SplitResumption[];
  id: string;
  shares: number;
  status: "proposed" | "locked" | "cancelled" | "done";
  /** Frozen at start for slots, or when the last legacy diner joined; zero during a legacy proposal. */
  amount: number;
  proposedBy: string;
  joined: number;
  /** This diner's seat, or null if they have not taken one. */
  mine: { shareNo: number; amount: number; paid: boolean } | null;
  /** What the table owes right now — what a proposal WOULD divide. */
  outstanding: number;
  /** Their own orders placed after it froze, which are theirs alone. */
  ownSince: number;
  /** Null means an old split has no trusted frozen principal for percentages. */
  tipPrincipal?: number | null;
  ownTipBase?: number;
}

/**
 * Is this table in the middle of dividing its bill?
 *
 * The question every route that settles a WHOLE bill has to ask, for the same
 * reason it asks about a waiter: two ways of paying, disagreeing about the
 * amount, is how a table pays twice.
 *
 * Three phones ordered; two of them agreed to halve it and it froze. The third
 * never joined, so its screen never hid the whole-bill button — and nothing on
 * the server refused it. Both halves paid, and the whole bill paid: one dinner,
 * charged twice.
 *
 * Asked of the sittings the table's UNPAID orders belong to, which is exactly
 * the set those routes would charge for — the same shape as `staffOpenedBill`,
 * and for the same reason: the sitting that is open right now is too narrow.
 */
export async function splitInProgress(
  restaurantId: string,
  tableId: string,
  sessionId?: string,
): Promise<boolean> {
  const orders = await readBillFlagOrders(restaurantId, tableId, sessionId);
  return splitInProgressForOrders(restaurantId, orders);
}

export function splitInProgressFromRows(
  orders: readonly BillOrderSession[],
  lockedSplit: BillOrderSession | undefined,
): boolean {
  const sessionId = lockedSplit?.session_id;
  return Boolean(sessionId) && orders.some(order => order.session_id === sessionId);
}

export async function splitInProgressForOrders(
  restaurantId: string,
  orders: readonly BillOrderSession[],
): Promise<boolean> {
  const sessions = billOrderSessionIds(orders);
  if (sessions.length === 0) return false;

  const { data, error } = await createAdminClient()
    .from("bill_splits")
    .select("session_id")
    .eq("restaurant_id", restaurantId)
    .in("session_id", sessions)
    .eq("status", "locked")
    .limit(1);
  if (error) throw new Error(`Could not read the table's splits: ${error.message}`);
  return splitInProgressFromRows(orders, data?.[0]);
}

/**
 * Closes any live division of this sitting's bill.
 *
 * Called when the money stops being outstanding some other way — the waiter
 * took cash, the floor wrote it off. A split left locked over a bill that is
 * already gone is a charge waiting to happen: `/api/split/pay` bills the share
 * frozen at the lock, and it has no idea the table has settled.
 */
export async function endSplitsFor(sessionId: string): Promise<void> {
  const db = createAdminClient();
  const { data: splits, error } = await db.from("bill_splits").select("id, order_ids")
    .eq("session_id", sessionId).in("status", ["proposed", "locked"]);
  if (error || !splits?.length) return;
  // Only a split whose own orders are all settled is over. An expired sitting
  // already has a close time, so collecting a dollar order there used to end
  // a part-paid peso split beside it, leaving its other parts uncollectable
  // (reviewbills 6). A legacy split froze no orders: it ends with the sitting.
  const frozen = splits.flatMap(s => s.order_ids ?? []);
  const { data: owing, error: readError } = frozen.length
    ? await db.from("orders").select("id").in("id", frozen).eq("paid", false).eq("written_off", false).is("account_id", null)
      .not("status", "in", "(cancelled,pending_payment)")
    : { data: [], error: null };
  if (readError) return;
  const stillOwed = new Set((owing ?? []).map(o => o.id));
  const over = splits.filter(s => !(s.order_ids ?? []).some((id: string) => stillOwed.has(id))).map(s => s.id);
  if (over.length) await db.from("bill_splits").update({ status: "done" }).in("id", over).in("status", ["proposed", "locked"]);
}

/** The live proposal or lock for a sitting, if there is one. */
export async function currentSplit(
  sessionId: string,
  diner: string,
  restaurantId: string,
  tableId: string,
  /**
   * The orders this phone says are its own.
   *
   * Which order belongs to which diner is checked against membership on the
   * stored order. Passed in and then checked against the sitting,
   * because without it every diner was shown everybody else's later round: one
   * person ordering a beer raised the bill of everyone who had already agreed.
   */
  ownOrderIds: string[] = [],
  member?: TableMember,
  billOrders?: Promise<Order[]>,
): Promise<SplitState | null> {
  if (!member || member.id !== diner || member.sessionId !== sessionId) return null;
  const db = createAdminClient();
  const { data: split } = await db
    .from("bill_splits")
    .select("id, shares, status, amount, proposed_by, locked_at, expires_at, model_version, revision, currency, first_payment_attempt_at, food_principal, food_tip_principal, order_ids")
    .eq("session_id", sessionId)
    .in("status", ["proposed", "locked"])
    .maybeSingle();
  if (!split) return null;

  // A legacy proposal nobody finished is not a proposal any more.
  // Slots never expire on a read: staff may be counting cash against them.
  if (split.model_version !== 2 && split.status === "proposed" && new Date(split.expires_at) < new Date()) {
    await db.from("bill_splits").update({ status: "cancelled" }).eq("id", split.id);
    return null;
  }

  const frozen = split.status === "locked" ? await dinerCheckoutOrders(split.order_ids ?? []) : [];
  if (split.status === "locked" && frozen.length !== split.order_ids?.length) throw new Error("Could not read frozen food");
  const tipPrincipal = splitTipPrincipal(split, frozen);
  const readBill = () => billOrders ?? fetchTableBill(restaurantId, tableId, "diner", sessionId, member);

  if (split.model_version === 2) {
    const slots = await splitSlots(restaurantId, split.id);
    const orders = await readBill();
    return { id: split.id, shares: split.shares, status: split.status, amount: Number(split.amount),
      proposedBy: split.proposed_by, joined: slots.filter(s => s.paid).length, mine: null,
      outstanding: tableBill(orders, []).total, ownSince: 0, modelVersion: 2, revision: split.revision,
      tipPrincipal, currency: split.currency, frozen: splitFrozen(split.first_payment_attempt_at, slots), slots,
      resumptions: await splitResumptions(restaurantId, split.id, split.revision, member.id) };
  }

  const { data: claims } = await db
    .from("bill_split_claims")
    .select("share_no, diner, amount, paid_at")
    .eq("split_id", split.id);

  const mine = (claims ?? []).find(c => c.diner === diner);
  const orders = await readBill();
  const bill = tableBill(orders, []);

  return {
    id: split.id,
    shares: split.shares,
    status: split.status,
    amount: Number(split.amount),
    proposedBy: split.proposed_by,
    joined: claims?.length ?? 0,
    mine: mine
      ? { shareNo: mine.share_no, amount: Number(mine.amount), paid: Boolean(mine.paid_at) }
      : null,
    outstanding: bill.total,
    tipPrincipal,
    ownTipBase: ordersTipBase(orders.filter(o => ownOrderIds.includes(o.id) && o.diner === member.id && !o.paid
      && Date.parse(o.created_at) > Date.parse(split.locked_at ?? ""))),
    ownSince: split.locked_at
      ? ownOrdersSince(orders.filter(o => o.diner === member.id), split.locked_at as string, ownOrderIds)
      : 0,
  };
}

/**
 * What this diner ordered after the table agreed.
 *
 * Summed from the orders themselves rather than trusted from the phone, and
 * only the ones placed after the freeze: everything before it went into the pot
 * the table divided.
 */
function ownOrdersSince(
  orders: { id: string; created_at: string; total: number | string; paid?: boolean; collected?: number }[],
  lockedAt: string,
  ownOrderIds: string[],
): number {
  const mine = new Set(ownOrderIds);
  // Parsed, not compared as text. Postgres hands back "+00:00" where JavaScript
  // writes "Z", so two instants a second apart can sort the wrong way round as
  // strings — which had every order on the table counted as ordered afterwards,
  // and each diner's share quietly doubled.
  const froze = Date.parse(lockedAt);
  return round2(
    orders
      .filter(o => mine.has(o.id) && !o.paid && Date.parse(o.created_at) > froze)
      .reduce((sum, o) => sum + Number(o.total) - Number(o.collected ?? 0), 0),
  );
}
