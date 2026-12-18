import { createHmac, randomUUID } from "node:crypto";
import { MARK } from "../api-fixtures.mjs";
import { LENT_ACCOUNT_PREFIX, lendCardAccount } from "../lent-stripe-account.mjs";

/**
 * One pending card pickup with its saved attempt. The card account and the
 * pickup settings are lent only while it is written: kept for longer, every
 * later case that needs a restaurant without cards would fail.
 */
export async function preparePickup(f) {
  const state = { restaurantId: f.restaurant.id, orderId: randomUUID(), attemptId: null, sessionId: null, intent: null };
  state.restoreAccount = await lendCardAccount(f.admin, state.restaurantId);
  f.addCleanup(async () => cleanupPickup(f, state));
  try {
    await writePickup(f, state);
  } finally {
    await giveBack(state);
  }
  f.paidPickup = state;
}

/** Puts the lent settings and account back, once. */
async function giveBack(state) {
  const { restoreSettings, restoreAccount } = state;
  state.restoreSettings = state.restoreAccount = undefined;
  try { await restoreSettings?.(); } finally { await restoreAccount?.(); }
}

async function writePickup(f, state) {
  const { data: settings, error: settingsError } = await f.admin.from("restaurant_pickup_settings")
    .select("*").eq("restaurant_id", state.restaurantId).maybeSingle();
  if (settingsError) throw new Error(`could not read pickup settings: ${settingsError.message}`);
  state.restoreSettings = async () => {
    const { error } = settings
      ? await f.admin.from("restaurant_pickup_settings").upsert(settings, { onConflict: "restaurant_id" })
      : await f.admin.from("restaurant_pickup_settings").delete().eq("restaurant_id", state.restaurantId);
    if (error) throw new Error(`could not put the pickup settings back: ${error.message}`);
  };
  const { error: settingsWriteError } = await f.admin.from("restaurant_pickup_settings").upsert({
    restaurant_id: state.restaurantId,
    enabled: true,
    prep_minutes: 20,
    hours: { enabled: true, rules: [{ days: [0, 1, 2, 3, 4, 5, 6], allDay: true }] },
  }, { onConflict: "restaurant_id" });
  if (settingsWriteError) throw new Error(`could not enable pickup for the fixture: ${settingsWriteError.message}`);

  const account = LENT_ACCOUNT_PREFIX;
  const amount = Math.round(Number(f.dish.price) * 100);
  if (amount <= 0) throw new Error("paid pickup fixture needs a positive card amount");
  const total = amount / 100;
  const currency = f.restaurant.currency.toUpperCase();
  const item = { itemId: f.dish.id, name: f.dish.name, emoji: f.dish.emoji ?? "🍽️", price: total, qty: 1, mods: {} };
  const metadata = { restaurant_id: state.restaurantId, order_id: state.orderId };
  state.attemptId = state.orderId;
  state.sessionId = `cs_test_${randomUUID().replaceAll("-", "")}`;
  state.intent = `pi_test_${randomUUID().replaceAll("-", "")}`;
  const { data: revision, error: revisionError } = await f.admin.from("order_catalog_revisions")
    .select("revision").eq("restaurant_id", state.restaurantId).maybeSingle();
  if (revisionError) throw new Error(`could not read catalog revision: ${revisionError.message}`);

  const attempt = {
    id: state.attemptId,
    restaurant_id: state.restaurantId,
    stripe_account_id: account,
    livemode: false,
    currency,
    amount_cents: amount,
    order_ids: [state.orderId],
    payable_order_ids: [state.orderId],
    idempotency_key: `checkout-${state.orderId}`,
    metadata,
    stripe_params: { session: { mode: "payment", metadata }, discount: null },
  };
  const order = {
    id: state.orderId,
    restaurant_id: state.restaurantId,
    request_ref: null,
    request_scope: null,
    table_id: null,
    table_label: null,
    session_id: null,
    diner: null,
    subtotal: total,
    service_fee: 0,
    tip: 0,
    tax_pct: 0,
    discount: 0,
    platform_fee: 0,
    total,
    currency,
    items: [item],
    note: `${MARK} paid pickup`,
    customer_name: `${MARK} Pickup`,
    paid: false,
  };
  const client = createHmac("sha256", process.env.SUPABASE_SECRET_KEY ?? "")
    .update(`paid-pickup:${state.restaurantId}:${state.orderId}`).digest("hex").slice(0, 20);
  const { data: created, error: createError } = await f.admin.rpc("create_pickup_order_v2", {
    p_restaurant: state.restaurantId,
    p_order: order,
    p_attempt: attempt,
    p_coupon: null,
    p_demand: [{ item_id: f.dish.id, qty: 1 }],
    p_inventory: false,
    p_threshold: 0,
    p_revision: revision?.revision?.toString() ?? "initial",
    p_pickup: { name: `${MARK} Pickup`, locale: "en" },
    p_client: client,
  });
  if (createError) throw new Error(`could not create pickup through create_pickup_order_v2: ${createError.message}`);
  if (created?.orderId !== state.orderId) throw new Error(`pickup writer returned ${JSON.stringify(created)}`);

  const session = {
    id: state.sessionId,
    object: "checkout.session",
    mode: "payment",
    status: "complete",
    payment_status: "paid",
    livemode: false,
    amount_total: amount,
    currency: currency.toLowerCase(),
    payment_intent: state.intent,
    metadata,
  };
  const record = {
    stripe_session_id: state.sessionId,
    restaurant_id: state.restaurantId,
    stripe_account_id: account,
    livemode: false,
    currency,
    amount_cents: amount,
    metadata,
  };
  const { error: bindError } = await f.admin.rpc("diner_checkout_bind_open_v1", {
    p_attempt: state.attemptId, p_record: record,
  });
  if (bindError) throw new Error(`could not bind local session to the saved attempt: ${bindError.message}`);
  const [{ data: progress, error: progressError }, { data: savedOrder, error: orderError }] = await Promise.all([
    f.admin.from("order_pickups").select("handoff_ref").eq("order_id", state.orderId).single(),
    f.admin.from("orders").select("kitchen_ticket_id").eq("id", state.orderId).single(),
  ]);
  if (progressError || orderError) throw new Error(`could not read pickup route references: ${progressError?.message ?? orderError?.message}`);
  state.handoffRef = progress.handoff_ref;
  state.ticketId = savedOrder.kitchen_ticket_id;
  state.account = account;
  state.session = session;
  state.event = {
    id: `evt_${randomUUID().replaceAll("-", "")}`,
    object: "event",
    api_version: "2025-08-27.basil",
    created: Math.floor(Date.now() / 1000),
    data: { object: session },
    livemode: false,
    pending_webhooks: 1,
    request: { id: null, idempotency_key: null },
    type: "checkout.session.completed",
    account,
  };
  f.paidPickupLastEvent = state.event;
}

/** Removes everything the pickup left, and says so when something stays. */
async function cleanupPickup(f, state) {
  const { admin } = f;
  await giveBack(state);
  const gone = async (what, query) => {
    const { error } = await query;
    if (error) throw new Error(`could not remove the paid pickup's ${what}: ${error.message}`);
  };
  const r = state.restaurantId;
  const { data: order, error } = await admin.from("orders").select("kitchen_ticket_id").eq("id", state.orderId).maybeSingle();
  if (error) throw new Error(`could not read the paid pickup to remove it: ${error.message}`);
  if (state.intent) {
    await gone("payment", admin.from("payments").delete().is("account_id", null).eq("restaurant_id", r).eq("stripe_payment_intent", state.intent));
    await gone("fee", admin.from("platform_fees").delete().eq("restaurant_id", r).eq("stripe_payment_intent", state.intent));
  }
  await gone("ticket email", admin.from("ticket_email_outbox").delete().eq("order_id", state.orderId));
  await gone("handoff log", admin.from("user_logs").delete().eq("restaurant_id", r)
    .eq("entity", "order").eq("action", "picked_up").like("detail", `order=${state.orderId.slice(0, 8)} ref=%`));
  if (state.attemptId) await gone("checkout", admin.from("diner_checkouts").delete().eq("id", state.attemptId));
  await gone("order", admin.from("orders").delete().eq("id", state.orderId));
  if (order?.kitchen_ticket_id) await gone("kitchen ticket", admin.from("kitchen_tickets").delete().eq("id", order.kitchen_ticket_id));
  for (const [table, column, value] of [["orders", "id", state.orderId], ["order_pickups", "order_id", state.orderId],
    ["order_pickup_private", "order_id", state.orderId], ["payments", "stripe_payment_intent", state.intent]]) {
    if (!value) continue;
    const { count, error: unread } = await admin.from(table).select("*", { count: "exact", head: true }).eq(column, value);
    if (unread || count) throw new Error(`the paid pickup left ${count ?? "unread"} row(s) in ${table}`);
  }
}
