import { after } from "next/server";
import { drainTicketEmails } from "@/lib/ticket-email";
import { NextRequest, NextResponse } from "next/server";
import { readStripeEvent } from "@/lib/stripe-webhook";
import { stripeLiveMode } from "@/lib/diner-checkout";
import { abandonCheckout, settleCheckout } from "@/lib/checkout-settle";
import { syncConnectAccount } from "@/lib/stripe-connect";
import { REFUND_FAILURE_EVENTS, reopenFailedRefund } from "@/lib/refunds/provider-failure";
import { enqueueRefundFee } from "@/lib/refunds/fee-queue";
import { DISPUTE_EVENTS } from "@/lib/disputes/types";
import { ingestDispute } from "@/lib/disputes/ingest";
import { expireSaldoSession, isSaldoSession, settleSaldoSession } from "@/lib/saldo/settle-load";
import { recordChargeRefunds } from "@/lib/saldo/charge-refunds";
import { recordRefundEvent, saldoRefundAttemptId } from "@/lib/saldo/refund-attempt";
import { failSaldoRefund, saldoRefundObligationId } from "@/lib/saldo/refund-obligation";
import { createAdminClient } from "@/lib/supabase/admin";
import type Stripe from "stripe";

export const runtime = "nodejs";

// POST /api/webhooks/stripe/connect — events on the RESTAURANTS' accounts.
//
// A diner's food is a direct charge on the restaurant's own Stripe account, so
// this is where the money a diner pays is confirmed. It is also the only place
// a payment is believed: a browser coming back from Stripe proves nothing, the
// signature and the durable record of our own checkout do.
//
// Register it in Stripe as "events on connected accounts" and give it its own
// signing secret — Stripe issues a separate one per endpoint, and using the
// platform's here fails every event with a 400 that looks like a delivery
// problem.
export async function POST(req: NextRequest) {
  const { event, refusal } = await readStripeEvent(
    req,
    process.env.STRIPE_WEBHOOK_SECRET_CONNECT,
    "connect",
  );
  if (refusal) return refusal;
  // A live Connect endpoint also receives connected accounts' test-mode
  // events (and the reverse). They can never be processed here, and answering
  // 500 makes Stripe retry each one for three days and may disable the
  // endpoint real payments depend on. Acknowledge and ignore them.
  if (isOtherModeEvent(event!)) return NextResponse.json({ received: true, ignored: "mode" });
  // Tickets this request's payment queued for the card's email go out once it
  // has answered; registered only once the caller and the request are valid.
  after(() => drainTicketEmails());

  // A saldo top-up is never an order: it is credited (or its reservation
  // cancelled) by its own path, which checks the saved attempt the same way.
  if (event!.type.startsWith("checkout.session.") && isSaldoSession(event!.data.object as Stripe.Checkout.Session)) {
    const session = event!.data.object as Stripe.Checkout.Session;
    if (event!.type === "checkout.session.completed" || event!.type === "checkout.session.async_payment_succeeded") {
      await settleSaldoSession(session, event!);
    } else if (event!.type === "checkout.session.expired") {
      await expireSaldoSession(session, event!);
    }
    return NextResponse.json({ received: true });
  }

  if (event!.type === "checkout.session.completed"
    || (event!.type === "checkout.session.async_payment_succeeded" && (event!.data.object as Stripe.Checkout.Session).metadata?.split_model === "2")) {
    await settleCheckout(event!.data.object as Stripe.Checkout.Session, event!);
  }

  // Opened Stripe Checkout and never paid. Give the coupon use back so a
  // limited code is not burned by an abandoned cart, and clear the order that
  // will never be paid for.
  if (event!.type === "checkout.session.expired"
    || (event!.type === "checkout.session.async_payment_failed" && (event!.data.object as Stripe.Checkout.Session).metadata?.split_model === "2")) {
    await abandonCheckout(event!.data.object as Stripe.Checkout.Session, event!);
  }

  // The restaurant's own account changed: Stripe finished reviewing it, asked
  // for more, or restricted it. Whether diners can pay it by card is read
  // again from Stripe. Subscribe this endpoint to `account.updated` too.
  if (event!.type === "account.updated" && event!.account) {
    await syncConnectAccount(event!.account);
  }

  // A refund Stripe reported as succeeded and then failed. Subscribe this
  // endpoint to `refund.failed` and `refund.updated` too; without them the
  // diner's money stays shown as returned.
  // A saldo refund obligation that failed is owed again (and counted for review).
  // A saldo refund attempt records whatever Stripe says of it. One made by hand
  // in Stripe's dashboard names neither, and is never matched to one: the
  // top-up's charge is read from Stripe and each such refund recorded (PR 5c).
  const ofTopUp = isForeignRefundEvent(event!)
    && await recordChargeRefunds(createAdminClient(), event!.data.object as Stripe.Refund | Stripe.Charge, event!.account, event!.livemode);

  if (!ofTopUp && REFUND_FAILURE_EVENTS.has(event!.type)) {
    const refund = event!.data.object as Stripe.Refund;
    const ours = saldoRefundObligationId(refund) ? failSaldoRefund : saldoRefundAttemptId(refund) ? recordRefundEvent : null;
    if (ours) {
      await ours(createAdminClient(), refund, event!.account, event!.livemode);
      // Anyone with the dashboard can write our metadata on a refund made by
      // hand: once ours knows its own, the charge is read for the others.
      await recordChargeRefunds(createAdminClient(), refund, event!.account, event!.livemode);
    } else await reopenFailedRefund(refund, event!.account);
  }

  // Manual Stripe refunds can arrive after all our own returns reconciled.
  // Commit discovery before acknowledging; a failed enqueue must be retried.
  // A saldo refund obligation carries no TableTap fee: nothing to reconcile.
  if (!ofTopUp && (event!.type === "charge.refunded"
    || (["refund.created", "refund.updated"].includes(event!.type)
      && (event!.data.object as Stripe.Refund).status === "succeeded"))
    && !(event!.data.object as Stripe.Refund | Stripe.Charge).metadata?.saldo_funding) {
    await enqueueRefundFee(event!.data.object as Stripe.Refund | Stripe.Charge, event!.account, event!.livemode);
  }

  if (DISPUTE_EVENTS.has(event!.type)) await ingestDispute(event!);

  return NextResponse.json({ received: true });
}

/** A refund event that does not say it is a saldo refund of ours: it may be a top-up's, refunded by hand. */
function isForeignRefundEvent(event: Stripe.Event): boolean {
  if (event.type === "charge.refunded") return true;
  if (!REFUND_FAILURE_EVENTS.has(event.type) && event.type !== "refund.created") return false;
  const refund = event.data.object as Stripe.Refund;
  return !saldoRefundObligationId(refund) && !saldoRefundAttemptId(refund);
}

/** True only when the key's mode is known and differs from the event's. */
function isOtherModeEvent(event: Stripe.Event): boolean {
  try { return event.livemode !== stripeLiveMode(); } catch { return false; }
}
