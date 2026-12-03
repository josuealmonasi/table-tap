import { settleSplitSlots } from "@/lib/split-slots-lifecycle";
import { finishDinerCheckout } from "@/lib/diner-attempt";
import { closeSessionsFor } from "@/lib/table-session";
import { createAdminClient } from "@/lib/supabase/admin";
import { unpackOrderIds } from "@/lib/stripe-limits";
import type Stripe from "stripe";
import { settleAccountCheckout } from "@/lib/account-checkout";
import { charged, settleCardOrders } from "@/lib/card-settle";
import { verifyDinerCheckout, type ConnectContext } from "@/lib/diner-checkout";
import { completedNoCostOrder } from "@/lib/checkout-completion";
import { takeFee } from "@/lib/platform-fee";
import { checkoutWriteError } from "@/lib/recovery/evidence-error";

// Abandoning a checkout lives beside it; the webhooks import both from here.
export { abandonCheckout } from "@/lib/checkout-abandon";

/**
 * What a completed or abandoned Stripe Checkout means for the money.
 *
 * Lifted out of the webhook route when the platform and connected-account
 * streams were split into two endpoints. All of this belongs to the connected
 * one: it is a diner's food, charged on the restaurant's own Stripe account.
 * Nothing here touches a subscription, which is the other account entirely.
 *
 * SERVER-ONLY. Every write is made with the secret key, because the only thing
 * vouching for the caller is Stripe's signature matched to our frozen checkout.
 */

/**
 * A payment that arrived. Stripe repeats a webhook it is not sure landed, so
 * every path here has to be safe to run twice — the guards are `.eq("paid",
 * false)` and `.is("paid_at", null)` rather than a flag anybody sets.
 */

/**
 * A payment that arrived, routed to the one thing it settles.
 *
 * Three shapes reach this, told apart by what we stamped on the session at
 * checkout: a share of a divided bill, a whole table being settled at once, or
 * a single order paid as it was placed. Stripe repeats a webhook it is not
 * sure landed, so each is written to be safe to run twice — the guards are
 * `.eq("paid", false)` and `.is("paid_at", null)`, never a flag we set.
 */
export async function settleCheckout(session: Stripe.Checkout.Session, context: ConnectContext): Promise<void> {
  // A browser proves nothing. Stripe's signature and our frozen checkout
  // must agree before any fee or food is marked paid.
  await verifyDinerCheckout(session, context);
  if (completedNoCostOrder(session)) {
    await settleOrder(session, true);
    await finishDinerCheckout(session, true);
    return;
  }
  if (session.payment_status !== "paid") return;

  // Our fee on this charge is real now, whichever shape it settles. First,
  // and thrown on failure, so a fee is never taken unrecorded: Stripe asks
  // again, and taking it twice changes nothing.
  const meta = session.metadata ?? {};
  await takeFee(session, { feeId: meta.fee_id, feeCents: meta.fee_cents, restaurantId: meta.restaurant_id });

  if (session.metadata?.account_checkout) await settleAccountCheckout(session);
  else if (session.metadata?.split_model === "2") await settleSplitSlots(session);
  else if (session.metadata?.split_id) await settleSplitShare(session);
  else if ((session.metadata?.settle_order_ids ?? "").trim()) await settleBill(session);
  else if (session.metadata?.order_id) await settleOrder(session);
  await finishDinerCheckout(session, true);
}

/**
 * One diner's share of a bill the table agreed to divide.
 *
 * Two things arrive together: the share itself, which belongs to no single
 * order, and whatever this diner ordered after the freeze, which belongs
 * entirely to them. The share is recorded against the sitting; the later
 * orders settle the ordinary way.
 *
 * Only when the last share lands does the food the table divided become paid.
 * Before that the bill is genuinely part-paid, and the floor should see
 * exactly that rather than a table that looks settled and is not.
 */
async function settleSplitShare(session: Stripe.Checkout.Session): Promise<void> {
  // `settleCheckout` only routes here when this is set.
  const splitId = session.metadata?.split_id ?? "";
  const db = createAdminClient();
  const shareNo = Number(session.metadata?.split_share ?? -1);
  const shareAmount = Number(session.metadata?.split_amount ?? 0);

  // A failure before anything is written is thrown, so the webhook answers 500
  // and Stripe sends the event again. Read as "no such split" or "not claimed",
  // it answered 200: the diner's money sat in Stripe, recorded nowhere, and
  // nothing would ever ask again. Nothing has been written at that point, and
  // the `paid_at is null` guard makes the retry safe.
  const { data: split, error: splitError } = await db
    .from("bill_splits")
    .select("id, restaurant_id, session_id, shares, status, locked_at")
    .eq("id", splitId)
    .maybeSingle();
  if (splitError) throw new Error(`settling a share: could not read the split: ${splitError.message}`);

  if (split) {
    // Their seat claimed, the money recorded and the gratuity put on the
    // sitting's oldest order, in one write (`settle_split_share`), marked once
    // — a webhook Stripe repeats claims nothing the second time. Stripe
    // charged the share AND the gratuity on it, and the payment carries both:
    // recording only the share said a smaller number arrived than did.
    const tip = Math.max(0, Number(session.metadata?.settle_tip ?? 0));
    const intent = typeof session.payment_intent === "string" ? session.payment_intent : null;
    const { data: claimed, error: claimError } = await db.rpc("settle_split_share_v2", {
      p_split: splitId,
      p_share: shareNo,
      p_amount: shareAmount,
      p_tip: tip,
      p_intent: intent,
    });
    if (claimError) throw new Error(`settling a share: could not mark it paid: ${claimError.message}`);

    // Claimed already. The same charge delivered again carries on below, its
    // steps safe to repeat; a DIFFERENT charge is a second payment for the
    // same share — the whole of it is the diner's money, owed back.
    if (claimed === false) {
      const { data: outcome, error: dupError } = await db.rpc("record_duplicate_share", {
        p_split: splitId,
        p_intent: intent,
        p_amount: charged(session),
      });
      if (dupError) throw new Error(`settling a share: could not record a second payment: ${dupError.message}`);
      if (outcome === "duplicate") return;
    }

    // Retry all remaining steps even if the share was already recorded.
    // Both fee assignment and order settlement are idempotent.
    // Anything they ordered after the freeze is theirs, and settles now:
    // the orders and their payments in one write.
    const ownIds = unpackOrderIds(session.metadata);
    if (ownIds.length > 0) {
      // What Stripe took for them: the whole charge less the share and its tip.
      await settleCardOrders(ownIds, session, "settling a share's own orders", {
        charged: charged(session) - shareAmount - tip,
      });
    }

    // The last share closes the pot: everything the table divided is paid
    // for, so the orders it covered stop being owed. Asked on every delivery,
    // not only the one that claimed the share: when closing failed, Stripe
    // sending the event again is what closes it, and that delivery finds the
    // share already claimed.
    await closeDividedBill(splitId, split.session_id as string);
  }
}

/**
 * Every share of a divided bill paid: the orders it covered are settled.
 *
 * No payment is written — each share is already in the ledger against the
 * sitting. Only a count that came back zero closes it. A count that failed was
 * read as zero, and that marked every order the table divided as paid while
 * other diners' shares were still owed: food out, unpaid. Left open instead,
 * the floor sees a part-paid bill, which is the truth. A close that failed is
 * thrown, so Stripe sends the event again.
 */
async function closeDividedBill(splitId: string, sessionId: string): Promise<void> {
  const db = createAdminClient();
  const { count: unpaidShares, error: countError } = await db
    .from("bill_split_claims")
    .select("share_no", { count: "exact", head: true })
    .eq("split_id", splitId)
    .is("paid_at", null);
  if (countError) {
    throw new Error(`settling a share: could not count the unpaid shares: ${countError.message}`);
  }
  if (unpaidShares !== 0) return;

  // Counting seats alone let a split frozen too low erase the rest of a bill.
  // The transaction locks the orders and checks real ledger credit before closing.
  const { data: covered, error } = await db.rpc("close_divided_bill_v2", { p_split: splitId });
  if (error) throw new Error(`settling a share: could not close the divided bill: ${error.message}`);
  if (covered !== true) throw new Error("settling a share: shares do not cover the divided bill");
  // On a retry the orders may already be paid, so the UPDATE returns none.
  // The split still tells us which sitting needs its final close attempt.
  await closeSessionsFor([{ session_id: sessionId }], "paid");
}

/**
 * A whole table settled in one payment: several orders, one card.
 */
async function settleBill(session: Stripe.Checkout.Session): Promise<void> {
  // Across every key the ids were written to, first key first. A session
  // created before the split shipped carries them all in the first one, and
  // reads back the same way.
  const settleIds = unpackOrderIds(session.metadata);
  // The tip was collected against the table, not a dish, so it rides on one
  // order: the first of the ones asked for if this delivery settles it,
  // otherwise the first it does settle — and only ever one THIS delivery
  // settled, because a tip is added to what is there and a repeated delivery
  // must not raise it again. Its payment carries it, so Stripe's MX$7.50 is
  // the ledger's MX$7.50, not MX$2.50 with the tip recorded nowhere.
  const tip = Math.max(0, Number(session.metadata?.settle_tip ?? 0));
  const settled = await settleCardOrders(settleIds, session, "settling a bill", {
    tip,
    tipOrder: settleIds[0],
  });

  // Paid in full is the ordinary way a table empties.
  await closeSessionsFor(settled.sessions, "paid");

  // The coupon use was reserved by this attempt before Stripe was asked.
  // `settle_card_orders_v2` applies its frozen per-order discounts with the
  // receipts. `finishDinerCheckout` confirms only this attempt's reservation.
  // The code stays on every discounted order, so it cannot take a second one.
}

/**
 * A single order paid at the moment it was placed.
 */
async function settleOrder(session: Stripe.Checkout.Session, noCost = false): Promise<void> {
  const orderId = session.metadata!.order_id!;
  const { data: sitting, error } = await createAdminClient().rpc("settle_single_card_order_v1", {
    p_order: orderId, p_session: session.id, p_no_cost: noCost,
    p_intent: typeof session.payment_intent === "string" ? session.payment_intent : session.payment_intent?.id ?? null,
  });
  if (error) throw checkoutWriteError("Could not settle single card order", error);
  await closeSessionsFor([{ session_id: sitting }], "paid");
}
