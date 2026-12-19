import assert from "node:assert/strict";
import { checkout, code, order, restaurant, row, value } from "./fixtures.mjs";

function dueRefund(db, tenant, intent) {
  return value(db, `insert into refunds_due (restaurant_id, stripe_payment_intent, amount, refunded_at)
    values ($1, $2, 100, now()) returning id as value`, [tenant, intent]);
}

async function feeFixture(db) {
  const { id: tenant } = await restaurant(db);
  const intent = `pi_${code()}`;
  const due = await dueRefund(db, tenant, intent);
  await db.query("insert into refund_fee_epochs (restaurant_id, stripe_payment_intent, epoch) values ($1, $2, 2)", [tenant, intent]);
  return {
    start: (fee, amount, epoch) => value(db, "select start_refund_due_fee_v2($1, $2, $3, $4, $5) as value",
      [tenant, due, fee, amount, epoch]),
    apply: (fee, amount) => value(db, "select start_refund_due_fee_apply($1, $2, $3, $4) as value", [tenant, due, fee, amount]),
    advance: (previous, epoch) => value(db, "select advance_refund_due_fee_v2($1, $2, $3, 450, 300, 500, null, $4) as value",
      [tenant, due, previous, epoch]),
    state: () => row(db, "select fee_request, fee_request_history, fee_target_cents from refunds_due where id = $1", [due]),
  };
}

const initialRequest = { fee_id: "fee_original", amount: 300 };

export const feeCases = [
  ["start_refund_due_fee_apply", async db => {
    const f = await feeFixture(db);
    assert.deepEqual(await f.apply("fee_original", 300), initialRequest);
    assert.deepEqual(await f.apply("fee_changed", 500), initialRequest);
    assert.deepEqual((await f.state()).fee_request, initialRequest);
  }],
  ["start_refund_due_fee_v2", async db => {
    const f = await feeFixture(db);
    assert.equal(await f.start("fee_stale", 500, 1), null);
    assert.equal((await f.state()).fee_request, null);
    assert.deepEqual(await f.start("fee_original", 300, 2), initialRequest);
    assert.equal(await f.start("fee_stale", 500, 1), null);
    assert.deepEqual(await f.start("fee_changed", 500, 2), initialRequest);
    assert.deepEqual((await f.state()).fee_request, initialRequest);
  }],
  ["advance_refund_due_fee_v2", async db => {
    const f = await feeFixture(db);
    assert.deepEqual(await f.start("fee_original", 300, 2), initialRequest);
    const before = await f.state();
    assert.equal(await f.advance(initialRequest, 1), null);
    assert.deepEqual(await f.state(), before);
    assert.equal(await f.advance({ ...initialRequest, amount: 299 }, 2), null);
    assert.deepEqual(await f.state(), before);

    // 300 remains in the saved request, but only 200 of the original fee remains.
    const next = { fee_id: "fee_original", amount: 150, attempt_no: 2 };
    assert.deepEqual(await f.advance(initialRequest, 2), next);
    assert.deepEqual(await f.state(), {
      fee_request: next,
      fee_request_history: [{
        ...initialRequest, provider_refund: null, returned_cents: 300, fee_total_cents: 500, outcome: "cannot_fit",
      }],
      fee_target_cents: 450,
    });
    assert.equal(await f.advance(initialRequest, 2), null);
    assert.equal((await f.state()).fee_request_history.length, 1);
  }],
];

export const stampCase = ["stamp_refund_due_charge", async db => {
  const { id: tenant, account: currentAccount } = await restaurant(db);
  const { id: other } = await restaurant(db);
  const intent = `pi_${code()}`;
  const foreignIntent = `pi_${code()}`;
  const checkoutAccount = `acct_${code()}`;
  await checkout(db, tenant, await order(db, tenant), { intent, currency: "USD", account: checkoutAccount });
  await checkout(db, other, await order(db, other), { intent: foreignIntent, currency: "USD" });
  const local = await value(db, `insert into refunds_due (restaurant_id, stripe_payment_intent, amount, currency, stripe_account_id)
    values ($1, $2, 100, 'MXN', $3) returning id as value`, [tenant, intent, currentAccount]);
  const foreign = await dueRefund(db, tenant, foreignIntent);
  const provenance = id => row(db, "select currency, stripe_account_id from refunds_due where id = $1", [id]);
  assert.deepEqual(await provenance(local), { currency: "USD", stripe_account_id: checkoutAccount });
  assert.deepEqual(await provenance(foreign), { currency: null, stripe_account_id: null });
}];
