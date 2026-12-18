import { createHmac } from "node:crypto";

/** Signs a body the way Stripe signs a webhook, with no Stripe client at all. */
export function signedHeaders(rawBody, secret) {
  const at = Math.floor(Date.now() / 1000);
  const signature = createHmac("sha256", secret).update(`${at}.${rawBody}`).digest("hex");
  return { "stripe-signature": `t=${at},v1=${signature}` };
}

export async function pickupSnapshot(f, p) {
  const [{ data: order, error: orderError }, { data: payments, error: paymentError },
    { data: pickup, error: pickupError }, { data: attempt, error: attemptError },
    { data: ticket, error: ticketError }, { data: outbox, error: outboxError },
    { data: fees, error: feeError }, { data: contact, error: contactError },
    { data: readyEmails, error: readyEmailError }] = await Promise.all([
    f.admin.from("orders").select("id, paid, status, total, fulfilment, kitchen_ticket_id, loyalty_card_id")
      .eq("id", p.orderId).maybeSingle(),
    f.admin.from("payments").select("id, amount, stripe_payment_intent, stripe_account_id, method")
      .eq("restaurant_id", p.restaurantId).eq("order_id", p.orderId),
    f.admin.from("order_pickups").select("status, promised_at, prep_minutes, handoff_ref")
      .eq("restaurant_id", p.restaurantId).eq("order_id", p.orderId).maybeSingle(),
    f.admin.from("diner_checkouts").select("status, stripe_payment_intent, stripe_account_id")
      .eq("id", p.attemptId).maybeSingle(),
    f.admin.from("kitchen_tickets").select("id, fulfilment, pickup_ref, pickup_promised_at")
      .eq("id", p.ticketId).maybeSingle(),
    f.admin.from("ticket_email_outbox").select("id").eq("order_id", p.orderId),
    f.admin.from("platform_fees").select("id").eq("restaurant_id", p.restaurantId).eq("stripe_payment_intent", p.intent),
    f.admin.from("order_pickup_private").select("email").eq("restaurant_id", p.restaurantId).eq("order_id", p.orderId).maybeSingle(),
    f.admin.from("pickup_ready_jobs").select("id").eq("restaurant_id", p.restaurantId).eq("order_id", p.orderId),
  ]);
  const error = [orderError, paymentError, pickupError, attemptError, ticketError, outboxError, feeError,
    contactError, readyEmailError].find(Boolean);
  if (error) throw new Error(`could not inspect paid pickup effect: ${error.message}`);
  return { order, payments: payments ?? [], pickup, attempt, ticket, outbox: outbox ?? [], fees: fees ?? [],
    contact, readyEmails: readyEmails ?? [] };
}

export function paidSnapshot(p, state) {
  return p.order?.paid === true && p.order.status === "received" && p.order.fulfilment === "pickup"
    && p.payments.length === 1 && Number(p.payments[0].amount) === state.session.amount_total / 100
    && p.payments[0].stripe_payment_intent === state.intent && p.payments[0].stripe_account_id === state.account
    && p.payments[0].method === "card"
    && p.pickup?.status === "confirmed" && Number.isFinite(Date.parse(p.pickup.promised_at))
    && Date.parse(p.pickup.promised_at) >= Date.now() + p.pickup.prep_minutes * 60_000 - 60_000
    && p.attempt?.status === "paid" && p.attempt.stripe_payment_intent === state.intent
    && p.attempt.stripe_account_id === state.account
    && p.order.loyalty_card_id === null && p.contact?.email == null && p.readyEmails.length === 0
    && p.ticket?.fulfilment === "pickup" && p.ticket.pickup_ref === p.pickup.handoff_ref
    && p.ticket.pickup_promised_at === p.pickup.promised_at && p.outbox.length === 0 && p.fees.length === 0;
}

export async function handoffLogCount(f) {
  const { count, error } = await f.admin.from("user_logs").select("id", { count: "exact", head: true })
    .eq("restaurant_id", f.paidPickup.restaurantId).eq("entity", "order").eq("action", "picked_up")
    .like("detail", `order=${f.paidPickup.orderId.slice(0, 8)} ref=%`);
  if (error) throw error;
  return count ?? 0;
}
