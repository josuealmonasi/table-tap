import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { actor, customer, flush, order, refused, restaurant, row, value } from "./fixtures.mjs";

async function chargedAccount(db, { journal = false, tip = 0 } = {}) {
  const { id: tenant } = await restaurant(db, { journal });
  const account = await customer(db, tenant);
  const sale = await order(db, tenant, { status: "completed", tip });
  const charged = await value(db, "select account_charge_v2($1, $2, $3, 100, $4) as value", [tenant, account, [sale], actor]);
  assert.equal(charged.outcome, "charged");
  await flush(db);
  return {
    tenant, account, sale,
    collect: async (amount, extraTip) => {
      const result = await value(db, "select account_settle_currency_v1($1, $2, $3, $4, 'cash', $5, $6, 'MXN') as value",
        [tenant, account, amount, extraTip, actor, randomUUID()]);
      assert.equal(result.outcome, "paid");
      await flush(db);
      return value(db, "select id as value from payments where account_id = $1", [account]);
    },
  };
}

export const changeCase = ["account_change", async db => {
  const f = await chargedAccount(db);
  const change = (action, limit = null) => value(db, "select account_change($1, $2, $3, $4, $5) as value",
    [f.tenant, f.account, action, limit, actor]);
  const state = () => row(db, "select status, credit_limit::int, closed_by, closed_at is not null as closed from customer_accounts where id = $1", [f.account]);

  assert.deepEqual(await change("close"), { outcome: "owes", owed: 100 });
  assert.deepEqual(await change("limit", 99.99), { outcome: "limit", owed: 100 });
  assert.deepEqual(await state(), { status: "open", credit_limit: 200, closed_by: null, closed: false });
  assert.equal((await change("limit", 100)).outcome, "changed");
  assert.deepEqual(await state(), { status: "open", credit_limit: 100, closed_by: null, closed: false });
  await f.collect(100, 0);
  assert.equal((await change("close")).outcome, "changed");
  assert.deepEqual(await state(), { status: "closed", credit_limit: 100, closed_by: actor, closed: true });
}];

export const journalCases = [
  ["keep_account_journal_source_v1", async db => {
    const f = await chargedAccount(db, { journal: true });
    const accountPayment = await f.collect(100, 5);
    const other = await restaurant(db);
    const sale = await order(db, other.id);
    assert.equal(await value(db, "select settle_orders_v2($1, $2, 'cash', $3, null, 100, 'MXN', true) as value",
      [other.id, [sale], actor]), 1);
    await flush(db);
    await refused(db, "restaurant journal activation is immutable", () => db.query(
      "update restaurants set account_journal_started_at = null where id = $1", [f.tenant]));
    await refused(db, "account journal cutoff is immutable", () => db.query(
      "update customer_accounts set journal_started_at = null where id = $1", [f.account]));
    await refused(db, "account journal cutoff is immutable", () => db.query(
      "update customer_accounts set restaurant_id = $2 where id = $1", [f.account, other.id]));
    await refused(db, "account collection source is immutable", () => db.query(
      "update payments set created_at = created_at - interval '1 day' where order_id = $1 and account_id is null", [sale]));
    await db.query("update customer_accounts set name = 'Updated contract name' where id = $1", [f.account]);
    assert.deepEqual(await row(db, `select a.name, a.journal_started_at is not null as started,
      p.account_added_tip_cents::int, p.account_tip_order_id
      from customer_accounts a join payments p on p.account_id = a.id where p.id = $1`, [accountPayment]),
    { name: "Updated contract name", started: true, account_added_tip_cents: 500, account_tip_order_id: f.sale });
  }],
  ["account_journal_expected_v1", async db => {
    const f = await chargedAccount(db, { journal: true, tip: 10 });
    const credit = await value(db, "select account_credit_v1($1, $2, 2000, 10000, 'error', 'Contract fixture', $3, $4) as value",
      [f.tenant, f.sale, actor, randomUUID()]);
    assert.equal(credit.outcome, "credited");
    await flush(db);
    const payment = await f.collect(80, 5);
    const { rows } = await db.query(`select kind, order_id, payment_id, adjustment_id, currency,
      amount_cents::int, tip_cents::int, service_cents::int, debt_delta_cents::int
      from account_journal_expected_v1($1) order by kind`, [f.account]);
    // The charge stays 100 even though the order now shows 85 after the credit and added tip.
    assert.deepEqual(rows, [
      { kind: "added_tip", order_id: f.sale, payment_id: payment, adjustment_id: null, currency: "MXN",
        amount_cents: 500, tip_cents: 500, service_cents: 0, debt_delta_cents: 500 },
      { kind: "charge", order_id: f.sale, payment_id: null, adjustment_id: null, currency: "MXN",
        amount_cents: 10000, tip_cents: 1000, service_cents: 0, debt_delta_cents: 10000 },
      { kind: "collection", order_id: null, payment_id: payment, adjustment_id: null, currency: "MXN",
        amount_cents: 8500, tip_cents: 1500, service_cents: 0, debt_delta_cents: -8500 },
      { kind: "credit", order_id: f.sale, payment_id: null, adjustment_id: credit.adjustmentId, currency: "MXN",
        amount_cents: 2000, tip_cents: 0, service_cents: 0, debt_delta_cents: -2000 },
    ]);
  }],
];
