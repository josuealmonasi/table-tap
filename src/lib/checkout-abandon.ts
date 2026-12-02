import { abandonSplitSlots } from "@/lib/split-slots-lifecycle";
import { finishDinerCheckout } from "@/lib/diner-attempt";
import type Stripe from "stripe";
import { unpackOrderIds } from "@/lib/stripe-limits";
import { abandonAccountCheckout } from "@/lib/account-checkout";
import { verifyDinerCheckout, type ConnectContext } from "@/lib/diner-checkout";
import { releaseSessionFee } from "@/lib/platform-fee";
import { retirePayNowAttempt } from "@/lib/checkout/paynow-attempt";

/** Repeated expiry deliveries return the coupon and reserved stock only once. */
export async function abandonCheckout(session: Stripe.Checkout.Session, context: ConnectContext): Promise<void> {
  await verifyDinerCheckout(session, context);
  if (session.payment_status === "paid") throw new Error("A paid checkout cannot expire");
  // The split returns its parts, coupon and fee together, including on retry.
  if (session.metadata?.split_model === "2") return await abandonSplitSlots(session);
  const orderId = session.metadata?.order_id;
  if (orderId && !session.metadata?.account_checkout && !unpackOrderIds(session.metadata).length) {
    if (session.status !== "expired" || session.payment_status !== "unpaid") {
      throw new Error("Single-order checkout has not expired unpaid");
    }
    await retirePayNowAttempt(null, orderId, session.id);
    return;
  }
  // Nobody paid: the fee and any attempt-owned coupon go back.
  await releaseSessionFee(session);
  await finishDinerCheckout(session, false);
  if (session.metadata?.account_checkout) await abandonAccountCheckout(session);
}
