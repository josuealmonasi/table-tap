import { lendCardAccount } from "../lent-stripe-account.mjs";
import { preparePickup } from "./paid-pickup-fixture.mjs";
import { handoffLogCount, paidSnapshot, pickupSnapshot, signedHeaders } from "./paid-pickup-effects.mjs";

function webhookCase(name, eventFor, expectedStatus) {
  return {
    name,
    as: "diner",
    method: "POST",
    path: "/api/webhooks/stripe/connect",
    rawBody: true,
    needsConnectWebhookSecret: true,
    arrange: f => lendCardAccount(f.admin, f.restaurant.id),
    body: async (f, saved) => {
      if (!f.paidPickup) await preparePickup(f);
      const event = eventFor(f.paidPickup);
      saved.paidPickupLastEvent = event;
      f.paidPickupLastEvent = event;
      return JSON.stringify(event);
    },
    headers: async f => signedHeaders(JSON.stringify(f.paidPickupLastEvent), process.env.STRIPE_WEBHOOK_SECRET_CONNECT),
    expect: [expectedStatus],
    effect: expectedStatus === 200 ? undefined : async f => {
      return stillPaid(f, "refused event changed saved payment state");
    },
  };
}

async function stillPaid(f, label) {
  const snapshot = await pickupSnapshot(f, f.paidPickup);
  if (!paidSnapshot(snapshot, f.paidPickup)) return `${label}: ${JSON.stringify(snapshot)}`;
  const logCount = await handoffLogCount(f);
  return logCount === 0 || `${label}: found ${logCount} handoff log(s)`;
}

/**
 * Every case here takes `saved`, used or not: that is how the runner knows they
 * are one chain, and a scoped run must not start at the handoff with no payment.
 */
export function paidPickupCases() {
  return [
    {
      ...webhookCase("POST /api/webhooks/stripe/connect (paid pickup settles and reaches kitchen)", p => p.event, 200),
      check: async (_data, f) => stillPaid(f, "settlement state"),
    },
    {
      ...webhookCase("POST /api/webhooks/stripe/connect (same pickup event twice)", p => p.event, 200),
      effect: async f => stillPaid(f, "repeat changed settlement state"),
    },
    ...[
      ["another connected account", p => ({ ...p.event, account: "acct_api_check_other" }), 500],
      ["a different amount", p => ({ ...p.event, data: { object: { ...p.session, amount_total: p.session.amount_total + 100 } } }), 500],
      ["a bad signature", p => p.event, 400],
    ].map(([label, eventFor, status]) => ({
      ...webhookCase(`POST /api/webhooks/stripe/connect (pickup refuses ${label})`, eventFor, status),
      headers: async f => label === "a bad signature"
        ? { "stripe-signature": "t=1,v1=invalid" }
        : signedHeaders(JSON.stringify(f.paidPickupLastEvent), process.env.STRIPE_WEBHOOK_SECRET_CONNECT),
    })),
    {
      name: "POST /api/orders/station (kitchen makes paid pickup ready)", as: "kitchen", method: "POST",
      path: "/api/orders/station", needsConnectWebhookSecret: true,
      body: async (f, saved) => { void saved; return { id: f.paidPickup.ticketId, station: "kitchen", revision: 0 }; },
      expect: [200],
      check: async (_data, f) => {
        const { data: order, error } = await f.admin.from("orders").select("status").eq("id", f.paidPickup.orderId).single();
        if (error) throw error;
        const { data: pickup } = await f.admin.from("order_pickups").select("status").eq("order_id", f.paidPickup.orderId).single();
        return order.status === "ready" && pickup?.status === "ready" || `order/pickup were ${order.status}/${pickup?.status}`;
      },
    },
    {
      name: "GET /api/order-status (pickup tracker shows ready)", as: "diner", method: "GET",
      // Read again when the case runs: the paid pickup exists only by then.
      path: (f, saved) => { void saved; return `/api/order-status?id=${f.paidPickup?.orderId ?? "pending"}`; },
      needsConnectWebhookSecret: true, expect: [200],
      check: d => d.pickup?.status === "ready" || `tracker showed ${d.pickup?.status}`,
    },
    {
      name: "POST /api/pickups (waiter cannot hand over a ready paid pickup)", as: "waiter", method: "POST",
      path: "/api/pickups", needsConnectWebhookSecret: true,
      body: async (f, saved) => { void saved; return { ref: f.paidPickup.handoffRef }; }, expect: [403],
      effect: async f => {
        const { data } = await f.admin.from("order_pickups").select("status").eq("order_id", f.paidPickup.orderId).single();
        return data?.status === "ready" || `waiter refusal left pickup ${data?.status}`;
      },
    },
    {
      name: "POST /api/pickups (cashier hands over paid pickup by reference)", as: "cashier", method: "POST",
      path: "/api/pickups", needsConnectWebhookSecret: true,
      body: async (f, saved) => { void saved; return { ref: f.paidPickup.handoffRef }; }, expect: [200],
      check: async (d, f) => {
        const { data: pickup } = await f.admin.from("order_pickups").select("status, picked_up_at").eq("order_id", f.paidPickup.orderId).single();
        const { data: order } = await f.admin.from("orders").select("status, paid").eq("id", f.paidPickup.orderId).single();
        f.paidPickup.handoffLogCount = await handoffLogCount(f);
        return d.ok === true && d.replay === false && pickup?.status === "picked_up" && pickup.picked_up_at
          && order?.status === "completed" && order.paid || `handoff response/state was ${JSON.stringify({ d, pickup, order })}`;
      },
    },
    {
      name: "POST /api/pickups (second cashier handoff is an idempotent replay)", as: "cashier", method: "POST",
      path: "/api/pickups", needsConnectWebhookSecret: true,
      body: async (f, saved) => { void saved; return { ref: f.paidPickup.handoffRef }; }, expect: [200],
      check: async (d, f) => {
        const { data: pickup } = await f.admin.from("order_pickups").select("status, picked_up_at").eq("order_id", f.paidPickup.orderId).single();
        const { data: order } = await f.admin.from("orders").select("status, paid").eq("id", f.paidPickup.orderId).single();
        const logCount = await handoffLogCount(f);
        return d.ok === true && d.replay === true && pickup?.status === "picked_up"
          && order?.status === "completed" && order.paid && logCount === f.paidPickup.handoffLogCount
          || `repeat was not a no-op: ${JSON.stringify({ d, pickup, order, logCount })}`;
      },
    },
  ];
}
