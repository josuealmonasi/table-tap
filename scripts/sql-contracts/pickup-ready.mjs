import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { actor, code, restaurant, row, value } from "./fixtures.mjs";
import { login, openPickup } from "./pickup.mjs";
import { paidPickup, readyPickup } from "./pickup-handoff.mjs";

// Order ahead, PR 5: a pickup that becomes ready queues one email notice when
// its customer gave an address; the cron claims it under a lease, sends with
// one key per order, and a send that may have arrived is never sent blindly
// after Resend's window. The contact is purged 30 days after the pickup is
// resolved, unless a refund or a dispute still needs it.

const NO_EMAIL = { name: "Ana", email: null, phone: "+525512345678" };

const jobsOf = (db, order) => db.query(`select channel, status, attempts, idempotency_key, outcome_unknown
  from pickup_ready_jobs where order_id = $1`, [order]).then(r => r.rows);
const job = (db, order) => row(db, `select id, status, attempts, outcome_unknown, lease_token, last_error
  from pickup_ready_jobs where order_id = $1`, [order]);
/** Claims everything due and answers the rows of these orders only. */
async function claim(db, orders, lease = 120) {
  const { rows } = await db.query("select * from public.claim_pickup_ready_jobs_v1(100, $1)", [lease]);
  return rows.filter(r => orders.includes(r.order_id));
}
const finish = (db, jobId, lease, outcome, retry = 0, error = null) =>
  value(db, "select public.finish_pickup_ready_job_v1($1, $2, $3, $4, $5) as value", [jobId, lease, outcome, retry, error]);
const handOver = async (db, tenant, id) => {
  const ref = await value(db, "select handoff_ref as value from order_pickups where order_id = $1", [id]);
  const done = await value(db, "select public.hand_over_pickup_v1($1, $2, $3, $4) as value",
    [tenant, await login(db, tenant, "cashier"), actor, ref]);
  assert.equal(done.outcome, "handed");
};
const purge = db => value(db, "select public.purge_pickup_contacts_v1() as value");
const contactLeft = (db, id) => value(db, `select (select count(*)::int from order_pickup_private where order_id = $1)
  + (select count(*)::int from orders where id = $1 and customer_name is not null) as value`, [id]);
/** The 30 days are up. */
const age = (db, id) => db.query("update order_pickup_private set purge_after = now() - interval '1 minute' where order_id = $1", [id]);

export const readyCases = [
  ["pickup ready: one email job per order, even when it is readied twice", async db => {
    const { id: tenant, account } = await restaurant(db);
    await openPickup(db, tenant);
    const id = await paidPickup(db, tenant, account);
    assert.deepEqual(await jobsOf(db, id), [], "a job before the pickup was ready");
    await db.query("update orders set status = 'preparing' where id = $1", [id]);
    await db.query("update orders set status = 'ready' where id = $1", [id]);
    // A plate sent back and readied again: still the one job, with its key.
    await db.query("update orders set status = 'preparing' where id = $1", [id]);
    assert.equal((await row(db, "select status from order_pickups where order_id = $1", [id])).status, "confirmed");
    await db.query("update orders set status = 'ready' where id = $1", [id]);
    assert.deepEqual(await jobsOf(db, id), [{ channel: "email", status: "pending", attempts: 0,
      idempotency_key: `pickup-ready-${id}`, outcome_unknown: false }]);
    // The station path makes it ready too, and queues the same way.
    const viaStation = await paidPickup(db, tenant, account);
    assert.equal((await value(db, "select public.mark_station_ready_v2($1, $2, 'kitchen', 0) as value",
      [tenant, viaStation])).outcome, "ok");
    assert.equal((await jobsOf(db, viaStation)).length, 1);
    // Nobody may write the queue but the server.
    for (const role of ["anon", "authenticated"]) {
      assert.equal(await value(db, `select has_table_privilege('${role}', 'public.pickup_ready_jobs', 'select')
        or has_function_privilege('${role}', 'public.claim_pickup_ready_jobs_v1(int, int)', 'execute') as value`), false);
    }
  }],
  ["pickup ready: no job without an email", async db => {
    const { id: tenant, account } = await restaurant(db);
    await openPickup(db, tenant);
    const id = await readyPickup(db, tenant, account, { contact: NO_EMAIL });
    assert.equal((await row(db, "select status from order_pickups where order_id = $1", [id])).status, "ready");
    assert.deepEqual(await jobsOf(db, id), []);
  }],
  ["pickup ready: claim under a lease, a lost lease reclaimed, the same key, finished once", async db => {
    const { id: tenant, account } = await restaurant(db);
    await openPickup(db, tenant);
    await db.query("update restaurants set name = 'Test Taqueria' where id = $1", [tenant]);
    const id = await readyPickup(db, tenant, account);
    // Sent back before the cron ran: it waits rather than announcing a plate still cooking.
    await db.query("update orders set status = 'preparing' where id = $1", [id]);
    assert.deepEqual(await claim(db, [id]), []);
    await db.query("update orders set status = 'ready' where id = $1", [id]);
    const [first] = await claim(db, [id]);
    assert.equal(first.email, "ana@example.invalid");
    assert.equal(first.restaurant_name, "Test Taqueria");
    assert.equal(first.idempotency_key, `pickup-ready-${id}`);
    assert.equal(first.attempt, 1);
    assert.match(first.handoff_ref, /^[ACDEFHJKMNPRTUVWXY34679]{5}$/);
    // Leased: a second run finds nothing.
    assert.deepEqual(await claim(db, [id]), []);
    // The lease runs out (the sender died): reclaimed, same key, the outcome now unknown.
    await db.query("update pickup_ready_jobs set lease_until = now() - interval '1 second' where order_id = $1", [id]);
    const [second] = await claim(db, [id]);
    assert.equal(second.idempotency_key, first.idempotency_key);
    assert.equal(second.attempt, 2);
    assert.notEqual(second.lease_token, first.lease_token);
    assert.equal((await job(db, id)).outcome_unknown, true);
    // The first sender's answer arrives late: refused, the second's stands.
    assert.equal(await finish(db, first.job_id, first.lease_token, "sent"), "lease_lost");
    assert.equal(await finish(db, second.job_id, second.lease_token, "nonsense"), "invalid");
    assert.equal(await finish(db, second.job_id, second.lease_token, "sent"), "ok");
    assert.equal((await job(db, id)).status, "sent");
    assert.equal(await finish(db, second.job_id, second.lease_token, "sent"), "lease_lost");
    assert.deepEqual(await claim(db, [id]), []);
  }],
  ["pickup ready: a refusal retries, a permanent one fails, the sixth attempt stops", async db => {
    const { id: tenant, account } = await restaurant(db);
    await openPickup(db, tenant);
    const id = await readyPickup(db, tenant, account);
    let [claimed] = await claim(db, [id]);
    assert.equal(await finish(db, claimed.job_id, claimed.lease_token, "retry", 300, "429"), "ok");
    assert.deepEqual(await claim(db, [id]), [], "retried before its time");
    assert.equal((await job(db, id)).outcome_unknown, false);
    await db.query("update pickup_ready_jobs set next_attempt_at = now() where order_id = $1", [id]);
    [claimed] = await claim(db, [id]);
    assert.equal(claimed.attempt, 2);
    assert.equal(await finish(db, claimed.job_id, claimed.lease_token, "failed", 0, "422 validation_error"), "ok");
    assert.equal((await job(db, id)).status, "failed");
    // Six refusals that Resend said it never accepted: failed, not uncertain.
    const other = await readyPickup(db, tenant, account);
    await db.query("update pickup_ready_jobs set attempts = 6 where order_id = $1", [other]);
    assert.deepEqual(await claim(db, [other]), []);
    assert.deepEqual({ status: (await job(db, other)).status }, { status: "failed" });
  }],
  ["pickup ready: an unknown send becomes uncertain after the window, never resent", async db => {
    const { id: tenant, account } = await restaurant(db);
    await openPickup(db, tenant);
    const id = await readyPickup(db, tenant, account);
    let [claimed] = await claim(db, [id]);
    assert.equal(await finish(db, claimed.job_id, claimed.lease_token, "unknown", 0, "503"), "ok");
    // Inside the window: retried with the same key, which Resend deduplicates.
    [claimed] = await claim(db, [id]);
    assert.equal(claimed.idempotency_key, `pickup-ready-${id}`);
    assert.equal(await finish(db, claimed.job_id, claimed.lease_token, "unknown", 0, "timeout"), "ok");
    // Past the window: nothing is sent, and the desk is told.
    await db.query("update pickup_ready_jobs set first_attempt_at = now() - interval '23 hours 1 minute' where order_id = $1", [id]);
    assert.deepEqual(await claim(db, [id]), []);
    const done = await job(db, id);
    assert.deepEqual({ status: done.status, unknown: done.outcome_unknown, lease: done.lease_token },
      { status: "uncertain", unknown: true, lease: null });
    assert.equal(await value(db, "select public.pickup_ready_due_v1() and exists (select 1 from pickup_ready_jobs where order_id = $1 and status = 'pending') as value", [id]), false);
    // A pickup handed over before its notice went out: skipped, never sent late.
    const handed = await readyPickup(db, tenant, account);
    await handOver(db, tenant, handed);
    assert.deepEqual(await claim(db, [handed]), []);
    assert.equal((await job(db, handed)).status, "skipped");
  }],
  ["pickup ready: each restaurant's job carries only its own order and contact", async db => {
    const a = await restaurant(db);
    const b = await restaurant(db);
    await openPickup(db, a.id);
    await openPickup(db, b.id);
    const mine = await readyPickup(db, a.id, a.account, { contact: { name: "Ana", email: "a@example.invalid", phone: null } });
    const theirs = await readyPickup(db, b.id, b.account, { contact: { name: "Bo", email: "b@example.invalid", phone: null } });
    const claimed = await claim(db, [mine, theirs]);
    assert.deepEqual(claimed.map(c => [c.restaurant_id, c.order_id, c.email]).sort(),
      [[a.id, mine, "a@example.invalid"], [b.id, theirs, "b@example.invalid"]].sort());
    // A job cannot hang from another restaurant's pickup.
    await db.query("savepoint other_tenant");
    await db.query("delete from pickup_ready_jobs where order_id = $1", [theirs]);
    await assert.rejects(db.query(`insert into pickup_ready_jobs (restaurant_id, order_id, channel, idempotency_key)
      values ($1::uuid, $2::uuid, 'email', 'pickup-ready-' || $2::uuid::text)`, [a.id, theirs]), { code: "23503" });
    await db.query("rollback to savepoint other_tenant");
    // Nor carry another order's key.
    await db.query("savepoint other_key");
    await db.query("delete from pickup_ready_jobs where order_id = $1", [mine]);
    await assert.rejects(db.query(`insert into pickup_ready_jobs (restaurant_id, order_id, channel, idempotency_key)
      values ($1::uuid, $2::uuid, 'email', 'pickup-ready-' || $3::uuid::text)`, [a.id, mine, theirs]), { code: "23514" });
    await db.query("rollback to savepoint other_key");
  }],
  ["pickup contact: purged 30 days after resolution, only resolved, holds respected", async db => {
    const { id: tenant, account } = await restaurant(db);
    await openPickup(db, tenant);
    // Unresolved: no clock, never purged, even with a date forced into the past.
    const waiting = await readyPickup(db, tenant, account);
    assert.equal(await value(db, "select purge_after as value from order_pickup_private where order_id = $1", [waiting]), null);
    await age(db, waiting);
    // Handed over: the clock starts at 30 days, and nothing goes before then.
    const handed = await readyPickup(db, tenant, account);
    await handOver(db, tenant, handed);
    assert.equal(await value(db, `select purge_after between now() + interval '29 days 23 hours' and now() + interval '30 days 1 hour'
      as value from order_pickup_private where order_id = $1`, [handed]), true);
    // Held: a duplicate charge not yet returned, and an open dispute.
    const owed = await readyPickup(db, tenant, account);
    await handOver(db, tenant, owed);
    await db.query(`insert into refunds_due (restaurant_id, stripe_payment_intent, amount, order_ids)
      values ($1, $2, 10, array[$3::uuid])`, [tenant, `pi_${code()}`, owed]);
    const disputed = await readyPickup(db, tenant, account);
    await handOver(db, tenant, disputed);
    await db.query(`insert into stripe_disputes (restaurant_id, stripe_account_id, livemode, stripe_dispute_id,
      stripe_charge_id, order_id, amount_minor, currency, status, reason, provider_created_at, reconciliation_state)
      values ($1, $2, false, $3, $4, $5, 1000, 'MXN', 'needs_response', 'fraudulent', now(), 'pending')`,
    [tenant, account, `dp_${code()}`, `ch_${code()}`, disputed]);
    // A no-show refunded: held until the refund to the customer has finished.
    const absent = await readyPickup(db, tenant, account);
    await db.query(`update order_pickups set promised_at = now() - interval '31 minutes',
      ready_at = now() - interval '31 minutes' where order_id = $1`, [absent]);
    const decided = await value(db, "select public.resolve_pickup_no_show_v1($1, $2, $3, $4, 'refund', 'Did not come', $5) as value",
      [tenant, await login(db, tenant, "manager"), actor, absent, randomUUID()]);
    assert.equal(decided.outcome, "resolved");
    for (const id of [owed, disputed, absent]) await age(db, id);
    const before = await purge(db);
    for (const id of [waiting, handed, owed, disputed, absent]) {
      assert.equal(await contactLeft(db, id), 2, `purged ${id} too early or while held`);
    }
    // Its 30 days up: the contact and the counter's copy of the name go; the order stays.
    await age(db, handed);
    assert.equal(await purge(db), before + 1);
    assert.equal(await contactLeft(db, handed), 0);
    assert.equal(await value(db, "select status as value from orders where id = $1", [handed]), "completed");
    assert.equal(await value(db, `select k.customer_name as value from kitchen_tickets k join orders o
      on o.kitchen_ticket_id = k.id where o.id = $1`, [handed]), null);
    // The hold lifts: the duplicate charge is returned, and the next purge takes it.
    await db.query("update refunds_due set refunded_at = now() where $1 = any(order_ids)", [owed]);
    await purge(db);
    assert.equal(await contactLeft(db, owed), 0);
    assert.equal(await contactLeft(db, disputed), 2);
  }],
];
