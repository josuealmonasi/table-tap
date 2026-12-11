import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { actor, code, flush, refused, restaurant, row, value } from "./fixtures.mjs";
import { login, openPickup, writePickup } from "./pickup.mjs";

// Order ahead, PR 4: only a paid pickup reaches the pass; a cashier, manager
// or owner hands a ready one over by its reference, once; nothing else
// completes it; a manager decides a no-show after the grace, and a no-show
// refund leaves the prepared food consumed. The pickup's status follows its
// order, and the standard-only money paths say "pickup" instead of a raw
// check violation.

const LINE = [{ name: "Taco", qty: 2, emoji: "🌮" }];

/** A pickup written by the checkout's writer and paid by the card settlement. */
export async function paidPickup(db, tenant, account, options = {}) {
  const { id } = await writePickup(db, tenant, account, { items: LINE, ...options });
  const session = `cs_${code()}`;
  const intent = `pi_${code()}`;
  await db.query("update diner_checkouts set stripe_session_id = $2, stripe_payment_intent = $3 where id = $1",
    [id, session, intent]);
  await db.query("select public.settle_single_card_order_v1($1, $2, $3, false)", [id, session, intent]);
  // The receipt is allocated to its order by a deferred trigger, as at commit.
  await flush(db);
  return id;
}

/** Ready on the pass, as the kitchen's last station leaves it. */
export async function readyPickup(db, tenant, account, options) {
  const id = await paidPickup(db, tenant, account, options);
  await db.query("update orders set status = 'preparing' where id = $1", [id]);
  await db.query("update orders set status = 'ready' where id = $1", [id]);
  return id;
}

const refOf = (db, id) => value(db, "select handoff_ref as value from order_pickups where order_id = $1", [id]);
const handOver = (db, tenant, user, ref) =>
  value(db, "select public.hand_over_pickup_v1($1, $2, $3, $4) as value", [tenant, user, actor, ref]);
const noShow = (db, tenant, user, order, decision, reason = "Did not come", ref = randomUUID()) =>
  value(db, "select public.resolve_pickup_no_show_v1($1, $2, $3, $4, $5, $6, $7) as value",
    [tenant, user, actor, order, decision, reason, ref]);
/** Past the grace: promised and ready 31 minutes ago. */
const lapse = (db, id) => db.query(`update order_pickups set promised_at = now() - interval '31 minutes',
  ready_at = now() - interval '31 minutes' where order_id = $1`, [id]);

export const handoffCases = [
  ["pickup reaches the pass only paid, with its reference and promise", async db => {
    const { id: tenant, account } = await restaurant(db);
    await openPickup(db, tenant);
    const { id } = await writePickup(db, tenant, account, { items: LINE });
    const ticket = () => db.query(`select k.fulfilment, k.pickup_ref, k.pickup_promised_at = p.promised_at as promised,
        k.status from kitchen_tickets k join orders o on o.kitchen_ticket_id = k.id
        join order_pickups p on p.order_id = o.id where o.id = $1`, [id]);
    assert.equal((await ticket()).rows.length, 0, "an unpaid pickup reached the pass");
    const ref = await refOf(db, id);
    assert.match(ref, /^[ACDEFHJKMNPRTUVWXY34679]{5}$/);
    // Not derived from the order id, which is the customer's tracker credential.
    assert.ok(!id.replaceAll("-", "").toUpperCase().includes(ref));
    const session = `cs_${code()}`;
    await db.query("update diner_checkouts set stripe_session_id = $2, stripe_payment_intent = $3 where id = $1",
      [id, session, `pi_${code()}`]);
    await db.query("select public.settle_single_card_order_v1($1, $2, (select stripe_payment_intent from diner_checkouts where id = $1), false)",
      [id, session]);
    assert.deepEqual((await ticket()).rows, [{ fulfilment: "pickup", pickup_ref: ref, promised: true, status: "received" }]);
    // A standard order's ticket says so and carries no pickup fields.
    const walkIn = await value(db, "insert into orders (restaurant_id, total, status) values ($1, 10, 'received') returning kitchen_ticket_id as value", [tenant]);
    assert.deepEqual(await row(db, "select fulfilment, pickup_ref, pickup_promised_at from kitchen_tickets where id = $1", [walkIn]),
      { fulfilment: "standard", pickup_ref: null, pickup_promised_at: null });
  }],
  ["pickup status follows its order: station ready, sent back, cancelled", async db => {
    const { id: tenant, account } = await restaurant(db);
    await openPickup(db, tenant);
    const id = await paidPickup(db, tenant, account);
    const state = () => row(db, "select status, ready_at is not null as ready from order_pickups where order_id = $1", [id]);
    // The kitchen's only station finishing makes the order ready, and the pickup with it.
    const station = await value(db, "select public.mark_station_ready_v2($1, $2, 'kitchen', 0) as value", [tenant, id]);
    assert.equal(station.outcome, "ok");
    assert.equal(await value(db, "select status as value from orders where id = $1", [id]), "ready");
    assert.deepEqual(await state(), { status: "ready", ready: true });
    await db.query("update orders set status = 'preparing' where id = $1", [id]);
    assert.deepEqual(await state(), { status: "confirmed", ready: false });
    // Cancelled with a refund obligation: the pickup says cancelled too.
    const manager = await login(db, tenant, "manager");
    const cancel = await value(db, `select public.prepare_order_refund_manager_v1($1, $2, $3, '[]'::jsonb, true, null,
      null, null, $4) as value`, [tenant, id, actor, manager]);
    assert.equal(cancel.outcome, "cancelled");
    assert.equal((await state()).status, "cancelled");
    assert.equal(await value(db, "select count(*)::int as value from refund_operations where adjustment_id = $1",
      [cancel.adjustment]), 1);
  }],
  ["pickup handoff: cashier, manager or owner, by reference, once", async db => {
    const { id: tenant, account } = await restaurant(db);
    const { id: other } = await restaurant(db);
    await openPickup(db, tenant);
    const id = await readyPickup(db, tenant, account);
    const ref = await refOf(db, id);
    for (const user of [await login(db, tenant, "waiter"), await login(db, tenant, "kitchen"),
      await login(db, other, "manager"), null]) {
      assert.equal((await handOver(db, tenant, user, ref)).outcome, "forbidden");
    }
    assert.equal(await value(db, "select status as value from orders where id = $1", [id]), "ready");
    assert.equal((await handOver(db, tenant, await login(db, tenant, "cashier"), "ZZZZZ")).outcome, "missing");
    const cashier = await login(db, tenant, "cashier");
    // Read out in lower case: still the same order.
    const done = await handOver(db, tenant, cashier, ref.toLowerCase());
    assert.deepEqual({ outcome: done.outcome, replay: done.replay, orderId: done.orderId },
      { outcome: "handed", replay: false, orderId: id });
    assert.deepEqual(await row(db, `select o.status, p.status as pickup, p.picked_up_by, p.picked_up_at is not null as at
      from orders o join order_pickups p on p.order_id = o.id where o.id = $1`, [id]),
    { status: "completed", pickup: "picked_up", picked_up_by: actor, at: true });
    // A second tap, or a second till, finds it already handed over.
    const again = await handOver(db, tenant, cashier, ref);
    assert.deepEqual({ outcome: again.outcome, replay: again.replay }, { outcome: "handed", replay: true });
    assert.equal(await value(db, `select count(*)::int as value from user_logs where restaurant_id = $1
      and action = 'picked_up'`, [tenant]), 1);
    // The manager and the owner hand over too.
    for (const role of ["manager", "owner_id"]) {
      const next = await readyPickup(db, tenant, account);
      assert.equal((await handOver(db, tenant, await login(db, tenant, role), await refOf(db, next))).outcome, "handed");
    }
  }],
  ["pickup is completed by its handoff only, and only once ready", async db => {
    const { id: tenant, account } = await restaurant(db);
    await openPickup(db, tenant);
    const cooking = await paidPickup(db, tenant, account);
    const cashier = await login(db, tenant, "cashier");
    assert.equal((await handOver(db, tenant, cashier, await refOf(db, cooking))).outcome, "not_ready");
    const ready = await readyPickup(db, tenant, account);
    // The board's "Entregado" and a waiter's delivery are this update.
    await refused(db, "pickup_handoff_required",
      () => db.query("update orders set status = 'completed' where id = $1", [ready]));
    // The paid-and-ready trigger never completes a pickup either: it is paid long before.
    assert.equal(await value(db, "select status as value from orders where id = $1", [ready]), "ready");
  }],
  ["pickup handoff and refund serialize: whichever decides first wins", async db => {
    const { id: tenant, account } = await restaurant(db);
    await openPickup(db, tenant);
    const manager = await login(db, tenant, "manager");
    const cashier = await login(db, tenant, "cashier");
    // Cancelled (and refunded) first: the handoff finds it inactive.
    const first = await paidPickup(db, tenant, account);
    const ref = await refOf(db, first);
    assert.equal((await value(db, `select public.prepare_order_refund_manager_v1($1, $2, $3, '[]'::jsonb, true, null,
      null, null, $4) as value`, [tenant, first, actor, manager])).outcome, "cancelled");
    assert.equal((await handOver(db, tenant, cashier, ref)).outcome, "inactive");
    // Handed over first: a cancellation changes nothing, and a no-show is refused.
    const second = await readyPickup(db, tenant, account);
    assert.equal((await handOver(db, tenant, cashier, await refOf(db, second))).outcome, "handed");
    const late = await value(db, `select public.prepare_order_refund_manager_v1($1, $2, $3, '[]'::jsonb, true, null,
      null, null, $4) as value`, [tenant, second, actor, manager]);
    assert.notEqual(late.outcome, "cancelled");
    await lapse(db, second);
    assert.equal((await noShow(db, tenant, manager, second, "refund")).outcome, "handed");
    // Recorded as a no-show first: the handoff is refused.
    const third = await readyPickup(db, tenant, account);
    const thirdRef = await refOf(db, third);
    await lapse(db, third);
    assert.equal((await noShow(db, tenant, manager, third, "keep")).outcome, "resolved");
    assert.equal((await handOver(db, tenant, cashier, thirdRef)).outcome, "resolved");
    assert.equal(await value(db, "select count(*)::int as value from refund_operations r join order_adjustments a on a.id = r.adjustment_id where a.order_id = any($1)",
      [[second, third]]), 0);
  }],
  ["pickup no-show: a manager decides, after 30 minutes, once", async db => {
    const { id: tenant, account } = await restaurant(db);
    await openPickup(db, tenant);
    const id = await readyPickup(db, tenant, account);
    const manager = await login(db, tenant, "manager");
    const early = await noShow(db, tenant, manager, id, "keep");
    assert.equal(early.outcome, "early");
    assert.ok(new Date(early.dueAt) > new Date(), "the grace runs from the later of the promise and readiness");
    // Readiness long ago does not shorten a promise still in the future.
    await db.query("update order_pickups set ready_at = now() - interval '2 hours' where order_id = $1", [id]);
    assert.equal((await noShow(db, tenant, manager, id, "keep")).outcome, "early");
    await lapse(db, id);
    for (const role of ["cashier", "waiter", "kitchen"]) {
      assert.equal((await noShow(db, tenant, await login(db, tenant, role), id, "keep")).outcome, "forbidden");
    }
    assert.equal((await noShow(db, tenant, manager, id, "keep", " ")).outcome, "invalid");
    assert.equal((await noShow(db, tenant, manager, id, "maybe")).outcome, "invalid");
    const kept = await noShow(db, tenant, manager, id, "keep", "Never came");
    assert.deepEqual({ outcome: kept.outcome, replay: kept.replay, adjustment: kept.adjustment },
      { outcome: "resolved", replay: false, adjustment: null });
    assert.deepEqual(await row(db, `select o.status, o.paid, p.status as pickup, p.no_show_by, p.no_show_decision,
        p.no_show_reason, p.no_show_at is not null as at from orders o join order_pickups p on p.order_id = o.id
      where o.id = $1`, [id]), {
      status: "completed", paid: true, pickup: "no_show", no_show_by: actor, no_show_decision: "keep",
      no_show_reason: "Never came", at: true,
    });
    assert.equal((await noShow(db, tenant, manager, id, "keep")).replay, true);
    assert.deepEqual(await noShow(db, tenant, manager, id, "refund"), { outcome: "decided", decision: "keep" });
    // The owner decides too.
    const next = await readyPickup(db, tenant, account);
    await lapse(db, next);
    assert.equal((await noShow(db, tenant, await login(db, tenant, "owner_id"), next, "keep")).outcome, "resolved");
  }],
  ["pickup no-show refund returns the money and keeps the stock consumed", async db => {
    const { id: tenant, account } = await restaurant(db);
    await openPickup(db, tenant);
    const menu = await value(db, "insert into menus (restaurant_id, name) values ($1, 'Contract') returning id as value", [tenant]);
    const item = await value(db, `insert into menu_items (restaurant_id, menu_id, name, price, stock)
      values ($1, $2, 'Taco', 50, 5) returning id as value`, [tenant, menu]);
    const stock = () => value(db, "select stock as value from menu_items where id = $1", [item]);
    const demand = [{ item_id: item, qty: 2 }];
    const items = [{ itemId: item, name: "Taco", qty: 2, emoji: "🌮" }];
    const id = await readyPickup(db, tenant, account, { demand, inventory: true, items });
    assert.equal(await stock(), 3);
    await lapse(db, id);
    const manager = await login(db, tenant, "manager");
    const ref = randomUUID();
    const refunded = await noShow(db, tenant, manager, id, "refund", "Never came", ref);
    assert.equal(refunded.outcome, "resolved");
    assert.ok(refunded.adjustment);
    assert.deepEqual(await row(db, `select a.kind, a.amount_cents, a.reason, o.total::numeric = 0 as zero, o.status,
        p.no_show_adjustment = a.id as linked,
        (select sum(r.amount) from refund_operations r where r.adjustment_id = a.id) = 100 as refund,
        (select bool_and(r.source = 'stripe' and r.status = 'pending') from refund_operations r where r.adjustment_id = a.id) as stripe
      from order_adjustments a join orders o on o.id = a.order_id join order_pickups p on p.order_id = o.id
      where a.id = $1`, [refunded.adjustment]), {
      kind: "return", amount_cents: 10000, reason: "no_show: Never came", zero: true, status: "completed",
      linked: true, refund: true, stripe: true,
    });
    assert.equal(await stock(), 3, "a no-show refund put the prepared food back on the menu");
    // The same request again returns the same decision, and no second return.
    const again = await noShow(db, tenant, manager, id, "refund", "Never came", ref);
    assert.deepEqual({ outcome: again.outcome, replay: again.replay, adjustment: again.adjustment },
      { outcome: "resolved", replay: true, adjustment: refunded.adjustment });
    assert.equal(await value(db, "select count(*)::int as value from order_adjustments where order_id = $1", [id]), 1);
    // Against that: a cancellation before it is made does give the stock back.
    const cancelled = await paidPickup(db, tenant, account, { demand, inventory: true, items });
    assert.equal(await stock(), 1);
    await value(db, `select public.prepare_order_refund_manager_v1($1, $2, $3, '[]'::jsonb, true, null, null, null, $4)
      as value`, [tenant, cancelled, actor, manager]);
    assert.equal(await stock(), 3);
  }],
  ["pickup is refused by name on the standard-only money paths", async db => {
    const { id: tenant, account } = await restaurant(db);
    await openPickup(db, tenant);
    const id = await paidPickup(db, tenant, account);
    const customer = await value(db, `insert into customer_accounts (restaurant_id, name, code, credit_limit, opened_by)
      values ($1, 'Contract customer', $2, 500, $3) returning id as value`, [tenant, code(), actor]);
    assert.deepEqual(await value(db, "select public.account_charge_v3($1, $2, $3, 100, $4) as value",
      [tenant, customer, [id], actor]), { outcome: "pickup" });
    assert.deepEqual(await value(db, "select public.write_off_orders($1, $2, $3, 'reason', null) as value",
      [tenant, [id], actor]), { outcome: "pickup" });
    assert.deepEqual(await value(db, `select public.write_off_remainder_v1($1, $2, 10000, 'MXN', $3, 'reason', null, $4, null)
      as value`, [tenant, [id], actor, randomUUID()]), { outcome: "pickup" });
    const request = await value(db, `insert into write_off_requests (restaurant_id, order_ids, amount, reason, requested_by)
      values ($1, $2, 100, 'reason', $3) returning id as value`, [tenant, [id], actor]);
    assert.equal(await value(db, "select public.approve_write_off_request_v2($1, $2, $3, 100, null) as value",
      [request, tenant, actor]), "pickup");
    assert.deepEqual(await row(db, "select paid, written_off, account_id from orders where id = $1", [id]),
      { paid: true, written_off: false, account_id: null });
  }],
];
