import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { actor, flush, order, refused, sitting, value } from "./fixtures.mjs";
import { bonus, debit, figures, load } from "./saldo-fixtures.mjs";
import { cancel, complete, credits, giveBack, lots, operations, shares } from "./saldo-returns-fixtures.mjs";
import { quoteBill, settle, wallet } from "./saldo-spend.mjs";

// Saldo, PR 5a: giving back a sale paid with the balance. The saldo share goes
// back to the lots the sale drew, in reverse; the other tender follows its own
// return path. Every case ends under the deferred checks (flush), so a refund
// without its credit, or an operation that does not reconcile, fails the case.
// Accounts that changed since the sale: saldo-returns-safety.mjs.

/** A completed, paid sale: the balance pays what it can, `method` the rest. */
async function sold(db, f, { method = null, terminal = null, ...shape } = {}) {
  const id = await order(db, f.tenant, shape);
  await settle(db, f, await quoteBill(db, f, [id]), method, { terminal });
  await complete(db, id);
  await flush(db);
  return id;
}

export const saldoReturnCases = [
  ["saldo_cancelled_sale_goes_back_to_its_own_lots_once", async db => {
    const f = await wallet(db, 6000);
    await bonus(db, f.tenant, f.card.id, 3000);
    await load(db, f.tenant, f.card.id, 4000);
    const id = await order(db, f.tenant);
    await settle(db, f, await quoteBill(db, f, [id]));
    await flush(db);
    assert.deepEqual(await lots(db, f), [["paid", 0], ["bonus", 0], ["paid", 3000]]);
    const done = await cancel(db, f, id);
    await flush(db);
    assert.equal(done.outcome, "cancelled");
    assert.deepEqual(await operations(db, id), [{ source: "saldo", cents: 10000, tip: 0, status: "succeeded" }]);
    assert.deepEqual(await lots(db, f), [["paid", 6000], ["bonus", 3000], ["paid", 4000]]);
    assert.deepEqual(await credits(db, f), [{ cents: 10000, paid: 7000, bonus: 3000 }]);
    // The same cancellation again answers the first one and credits nothing.
    assert.deepEqual(await cancel(db, f, id), { outcome: "cancelled", adjustment: done.adjustment });
    await flush(db);
    assert.equal((await figures(db, f.tenant, f.card.id)).posted, 13000);
  }],
  ["saldo_partial_then_full_return_reverses_the_draws", async db => {
    const f = await wallet(db, 6000);
    await bonus(db, f.tenant, f.card.id, 3000);
    await load(db, f.tenant, f.card.id, 4000);
    const id = await sold(db, f);
    // The sale drew bonus 30, then paid 60 and paid 10: the last drawn goes back first.
    assert.deepEqual(shares(await giveBack(db, f, id, 2500)), { saldo: 2500 });
    await flush(db);
    assert.deepEqual(await lots(db, f), [["paid", 1500], ["bonus", 0], ["paid", 4000]]);
    await giveBack(db, f, id, 7500);
    await flush(db);
    assert.deepEqual(await lots(db, f), [["paid", 6000], ["bonus", 3000], ["paid", 4000]]);
    assert.deepEqual(await credits(db, f), [{ cents: 2500, paid: 2500, bonus: 0 }, { cents: 7500, paid: 4500, bonus: 3000 }]);
    // What came back is spendable again, bonus first as ever.
    const again = await debit(db, f.tenant, f.card.id, f.card.digest, 13000);
    assert.deepEqual([again.paid_cents, again.bonus_cents], [-10000, -3000]);
    await flush(db);
  }],
  ["saldo_mixed_return_splits_by_what_each_tender_paid", async db => {
    // 40.00 saldo and 60.00 cash: each return gives back 40% and 60% of its food.
    const f = await wallet(db, 4000);
    const id = await sold(db, f, { method: "cash" });
    assert.deepEqual(shares(await giveBack(db, f, id, 3333)), { saldo: 1333, cash: 2000 });
    await flush(db);
    assert.deepEqual(shares(await giveBack(db, f, id, 3333)), { saldo: 1333, cash: 2000 });
    await flush(db);
    assert.deepEqual(shares(await giveBack(db, f, id, 3334)), { saldo: 1334, cash: 2000 });
    await flush(db);
    assert.equal((await figures(db, f.tenant, f.card.id)).posted, 4000);
    // Only the cash waits for a person.
    assert.deepEqual((await operations(db, id)).map(o => [o.source, o.status]),
      [["saldo", "succeeded"], ["cash", "pending"], ["saldo", "succeeded"], ["cash", "pending"], ["saldo", "succeeded"], ["cash", "pending"]]);
  }],
  ["saldo_any_sequence_of_returns_ends_at_the_same_centavo", async db => {
    const f = await wallet(db, 4000);
    const id = await sold(db, f, { method: "cash" });
    const back = { saldo: 0, cash: 0 };
    // round(0.4), round(0.8), round(1.2): a centavo of saldo only on the second.
    const steps = [[1, 0], [1, 1], [1, 0], [1247, 499], [4999, 2000], [3751, 1500]];
    for (const [cents, saldo] of steps) {
      const share = shares(await giveBack(db, f, id, cents));
      await flush(db);
      assert.equal(share.saldo ?? 0, saldo);
      assert.equal((share.saldo ?? 0) + (share.cash ?? 0), cents);
      back.saldo += share.saldo ?? 0;
      back.cash += share.cash ?? 0;
    }
    assert.deepEqual(back, { saldo: 4000, cash: 6000 });
  }],
  ["saldo_never_gives_back_a_tip", async db => {
    // Food 100.00 and tip 10.00: 40.00 saldo, 70.00 on the terminal with the tip inside.
    const f = await wallet(db, 4000);
    const id = await sold(db, f, { total: 110, tip: 10, method: "card", terminal: "AB-12" });
    assert.deepEqual(shares(await giveBack(db, f, id, 5000)), { saldo: 2000, terminal: 3000 });
    await flush(db);
    const rest = await giveBack(db, f, id, 6000);
    await flush(db);
    assert.deepEqual(shares(rest), { saldo: 2000, terminal: 4000 });
    assert.equal(Number(rest.operations.find(o => o.source === "saldo").tip), 0);
    assert.equal(Number(rest.operations.find(o => o.source === "terminal").tip), 10);
    assert.equal((await figures(db, f.tenant, f.card.id)).posted, 4000);
  }],
  ["saldo_return_never_touches_the_drawer_or_the_terminal", async db => {
    const f = await wallet(db, 4000);
    const shift = await value(db, "insert into cash_shifts (restaurant_id, opened_by, opening_amount) values ($1, $2, 100) returning id as value",
      [f.tenant, actor]);
    const expected = async () => Number((await value(db, "select cash_shift_totals($1, $2, clock_timestamp()) as value", [f.tenant, shift])).expected);
    const id = await order(db, f.tenant);
    await settle(db, f, await quoteBill(db, f, [id]), "cash", { shift });
    await complete(db, id);
    await flush(db);
    assert.equal(await expected(), 160);
    const done = await giveBack(db, f, id, 5000);
    await flush(db);
    assert.equal(await expected(), 160, "the cash has not left yet, and the saldo never was there");
    const cash = done.operations.find(o => o.source === "cash");
    await value(db, "select finish_refund_operation_v2($1, $2, $3, null, 'succeeded', $3) as value", [f.tenant, cash.id, actor]);
    await flush(db);
    assert.equal(await expected(), 130, "only the cash part leaves the drawer");
    assert.equal(await value(db, "select count(*)::int as value from terminal_deposit_ledger_v1($1, 'MXN')", [f.tenant]), 0);
    // Both readers of returns see both parts, each under its own source.
    for (const call of ["order_return_events_v1($1, 'MXN')", "order_return_events_v1($1, 'MXN', '-infinity', 'infinity')"]) {
      const { rows } = await db.query(`select source, amount_cents, payout_actor from ${call} order by source`, [f.tenant]);
      assert.deepEqual(rows, [{ source: "cash", amount_cents: 3000, payout_actor: actor }, { source: "saldo", amount_cents: 2000, payout_actor: actor }]);
    }
  }],
  ["saldo_return_replays_and_refuses_another_request", async db => {
    const f = await wallet(db, 10000);
    const id = await sold(db, f);
    const ref = randomUUID();
    const shown = { total: 10000, tip: 0, service: 0 };
    const first = await giveBack(db, f, id, 4000, { ref, shown });
    const again = await giveBack(db, f, id, 4000, { ref, shown });
    assert.deepEqual([first.replay, again.replay, again.adjustment], [false, true, first.adjustment]);
    assert.deepEqual(shares(again), { saldo: 4000 });
    assert.equal((await giveBack(db, f, id, 4001, { ref, shown })).outcome, "conflict");
    // A second manager's screen from before the first return gives back nothing.
    assert.equal((await giveBack(db, f, id, 4000, { shown })).outcome, "changed");
    await flush(db);
    assert.deepEqual(await credits(db, f), [{ cents: 4000, paid: 4000, bonus: 0 }]);
    // Two returns back to back, each with its own reference, are two returns.
    await giveBack(db, f, id, 3000);
    await giveBack(db, f, id, 3000);
    await flush(db);
    assert.equal((await figures(db, f.tenant, f.card.id)).posted, 10000);
  }],
  ["saldo_over_return_is_refused", async db => {
    const f = await wallet(db, 10000);
    const id = await sold(db, f);
    assert.equal((await giveBack(db, f, id, 10001)).outcome, "capacity");
    const { adjustment } = await giveBack(db, f, id, 10000);
    await flush(db);
    assert.equal((await giveBack(db, f, id, 1)).outcome, "capacity");
    // Not through the ledger's own primitive either: that sale has nothing left to give back.
    await refused(db, "saldo_refused:return_unmatched", async () => {
      const operation = await value(db, `insert into refund_operations (restaurant_id, adjustment_id, source, amount, tip, currency)
        values ($1, $2, 'saldo', 1, 0, 'MXN') returning id as value`, [f.tenant, adjustment]);
      await db.query(`insert into refund_allocations (restaurant_id, operation_id, allocation_id, amount, tip)
        select $1, $2, a.id, 1, 0 from payment_allocations a where a.order_id = $3`, [f.tenant, operation, id]);
      await db.query("select saldo_return_operation_v1($1, $2, $3)", [f.tenant, operation, actor]);
    });
    assert.equal((await figures(db, f.tenant, f.card.id)).posted, 10000);
  }],
  ["saldo_one_payment_over_two_orders_returns_each_apart", async db => {
    const f = await wallet(db, 12000);
    await load(db, f.tenant, f.card.id, 8000);
    const place = await sitting(db, f.tenant);
    const one = await order(db, f.tenant, place);
    const two = await order(db, f.tenant, place);
    await settle(db, f, await quoteBill(db, f, [one, two], { table: place.table }));
    await flush(db);
    assert.deepEqual(await lots(db, f), [["paid", 0], ["paid", 0]]);
    await cancel(db, f, one);
    await flush(db);
    assert.deepEqual(await lots(db, f), [["paid", 2000], ["paid", 8000]]);
    await cancel(db, f, two);
    await flush(db);
    assert.deepEqual(await lots(db, f), [["paid", 12000], ["paid", 8000]]);
  }],
  ["cash_and_terminal_returns_are_unchanged_by_saldo", async db => {
    const f = await wallet(db, 5000);
    const id = await order(db, f.tenant, { total: 110, tip: 10 });
    await db.query("select set_config('tabletap.allocation_writer', 'v1', true)");
    await db.query(`insert into payments (restaurant_id, order_id, amount, tip, method, actor_email, created_at) values
      ($1, $2, 60, 0, 'cash', $3, now() - interval '2 minutes'), ($1, $2, 50, 10, 'card', $3, now() - interval '1 minute')`,
    [f.tenant, id, actor]);
    await db.query("update orders set paid = true where id = $1", [id]);
    await complete(db, id);
    await flush(db);
    // The oldest receipt first, whole, then the next: never in proportion.
    assert.deepEqual(shares(await giveBack(db, f, id, 5000)), { cash: 5000 });
    await flush(db);
    assert.deepEqual(shares(await giveBack(db, f, id, 6000)), { cash: 1000, terminal: 5000 });
    await flush(db);
    assert.ok((await operations(db, id)).every(o => o.status === "pending"), "each still waits for a person");
    const cancelled = await order(db, f.tenant);
    await db.query(`insert into payments (restaurant_id, order_id, amount, method, actor_email) values ($1, $2, 100, 'cash', $3)`,
      [f.tenant, cancelled, actor]);
    await db.query("update orders set paid = true where id = $1", [cancelled]);
    // The sale commits before anybody cancels it: its payment is tied to the order by then.
    await flush(db);
    assert.equal((await cancel(db, f, cancelled)).outcome, "cancelled");
    await flush(db);
    assert.deepEqual(await operations(db, cancelled), [{ source: "cash", cents: 10000, tip: 0, status: "pending" }]);
    assert.deepEqual(await credits(db, f), []);
  }],
  // Two cashiers give the same sale back at once: the second waits for the
  // first, so it reads what is left after it. Nothing is committed here.
  ["returns_wait_for_the_restaurant_money_lock", async (db, connect) => {
    const { rows: [restaurant] } = await db.query("select id from restaurants order by created_at limit 1");
    assert.ok(restaurant, "a restaurant to lock");
    const none = randomUUID();
    const calls = [
      ["prepare_order_refund($1, $2, $3, '[]', true, null, null, null)", [restaurant.id, none, actor]],
      ["return_on_order_v1($1, $2, 100, $3, 'Contract race', null, $4, 100, 0, 0)", [restaurant.id, none, actor, randomUUID()]],
    ];
    const second = await connect();
    try {
      for (const [call, values] of calls) {
        const attempt = async () => {
          await second.query("begin");
          try {
            await second.query("set local lock_timeout = '500ms'");
            return (await second.query(`select ${call} as value`, values)).rows[0].value.outcome;
          } finally { await second.query("rollback"); }
        };
        await db.query("savepoint first_cashier");
        await db.query("select lock_restaurant_money($1)", [restaurant.id]);
        await assert.rejects(attempt, { code: "55P03" }, `${call} must wait for the other cashier`);
        // Rolling back to the savepoint frees the lock, and the same call goes through.
        await db.query("rollback to savepoint first_cashier");
        assert.equal(await attempt(), "missing");
      }
    } finally { second.release(); }
  }],
];
