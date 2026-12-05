import assert from "node:assert/strict";
import { actor, code, customer, flush, order, refused, restaurant, row, sitting, value } from "./fixtures.mjs";

async function receipt(db, { method = "cash", cancelled = false } = {}) {
  const tenant = await restaurant(db);
  const sale = await order(db, tenant.id, { tip: 20 });
  const intent = method === "card" ? `pi_${code()}` : null;
  const orderAdjustment = cancelled ? await cancel(db, tenant.id, sale) : null;
  if (cancelled) {
    // A legacy receipt can arrive after the order already has a cancellation.
    // The seed path preserves its explicit allocation so the tests can vary the return.
    await db.query("select set_config('tabletap.allocation_writer', '', true), set_config('tabletap.allocation_origin', 'fixture_history', true)");
  } else {
    await db.query("select set_config('tabletap.allocation_writer', 'v1', true)");
  }
  const payment = await value(db, `insert into payments (restaurant_id, order_id, amount, tip, method, actor_email, stripe_payment_intent)
    values ($1, $2, 100, 20, $3, $4, $5) returning id as value`, [tenant.id, sale, method, actor, intent]);
  await flush(db);
  const allocation = await value(db, "select id as value from payment_allocations where payment_id = $1", [payment]);
  return { tenant: tenant.id, account: tenant.account, sale, payment, allocation, intent, orderAdjustment };
}

async function cancel(db, tenant, sale) {
  const result = await value(db, "select prepare_order_refund($1, $2, $3, '[]', false, null, null, null) as value", [tenant, sale, actor]);
  assert.equal(result.outcome, "cancelled");
  assert.ok(result.adjustment);
  return result.adjustment;
}

async function refund(db, fixture, {
  amount = 40, tip = 10, headerAmount = amount, orderAdjustment = fixture.orderAdjustment, currency = "MXN",
  source = fixture.intent ? "stripe" : "cash", intent = fixture.intent, account = fixture.intent ? fixture.account : null,
} = {}) {
  const operation = await value(db, `insert into refund_operations (restaurant_id, adjustment_id, source, amount, tip,
      currency, stripe_payment_intent, stripe_account_id)
    values ($1, $2, $3, $4, $5, $6, $7, $8) returning id as value`,
  [fixture.tenant, orderAdjustment, source, headerAmount, tip, currency, intent, account]);
  const allocation = await value(db, `insert into refund_allocations (restaurant_id, operation_id, allocation_id, amount, tip)
    values ($1, $2, $3, $4, $5) returning id as value`, [fixture.tenant, operation, fixture.allocation, amount, tip]);
  return { operation, allocation };
}

export const cases = [
  ["check_refund_allocations", async db => {
    const f = await receipt(db, { cancelled: true });
    await refund(db, f);
    const other = await cancel(db, f.tenant, await order(db, f.tenant, { tip: 20 }));
    await flush(db);
    // Each new refund fits by itself. The original allocation is 100, including 20 tip.
    for (const [amount, tip] of [[61, 10], [20, 11], [55, 4]]) {
      await refused(db, "return exceeds original coverage", () => refund(db, f, { amount, tip }));
    }
    await refused(db, "return belongs to another order", () => refund(db, f, { orderAdjustment: other, amount: 10, tip: 0 }));
    await refused(db, "return allocation does not reconcile", async () => {
      await refund(db, f, { amount: 10, tip: 0, headerAmount: 11 });
      await db.query("set constraints check_refund_allocations immediate");
    });
    await refund(db, f, { amount: 60, tip: 10 });
    await flush(db);
    assert.deepEqual(await row(db, `select count(*)::int as count, sum(amount)::int as amount, sum(tip)::int as tip
      from refund_allocations where allocation_id = $1`, [f.allocation]), { count: 2, amount: 100, tip: 20 });
  }],
  ["check_receipt_allocations", async db => {
    const { id: tenant } = await restaurant(db);
    const place = await sitting(db, tenant);
    const sale = await order(db, tenant, { ...place, total: 80, tip: 15 });
    // Model a receipt with a known portion and a residual awaiting attribution.
    const payment = await value(db, `insert into payments (restaurant_id, session_id, amount, tip, method, actor_email)
      values ($1, $2, 100, 20, 'cash', $3) returning id as value`, [tenant, place.session, actor]);
    await flush(db);
    await db.query(`update payments set allocation_version = 1, unallocated_amount = 20, unallocated_tip = 5
      where id = $1 and account_id is null`, [payment]);
    await db.query(`insert into payment_allocations (restaurant_id, payment_id, order_id, amount, tip, provenance)
      values ($1, $2, $3, 80, 15, 'exact')`, [tenant, payment, sale]);
    await flush(db);
    for (const [amount, tip] of [[19, 5], [20, 4]]) {
      await refused(db, "receipt allocation does not reconcile", () => db.query(
        "update payments set unallocated_amount = $2, unallocated_tip = $3 where id = $1 and account_id is null", [payment, amount, tip]));
    }
    const anotherSale = await order(db, tenant, place);
    await refused(db, "receipt allocation does not reconcile", () => db.query(
      `insert into payment_allocations (restaurant_id, payment_id, order_id, amount, tip, provenance)
       values ($1, $2, $3, 1, 0, 'exact')`, [tenant, payment, anotherSale]));
    assert.deepEqual(await row(db, `select sum(a.amount)::int as allocated, sum(a.tip)::int as allocated_tip,
      p.unallocated_amount::int, p.unallocated_tip::int from payments p join payment_allocations a on a.payment_id = p.id
      where p.id = $1 group by p.id`, [payment]),
    { allocated: 80, allocated_tip: 15, unallocated_amount: 20, unallocated_tip: 5 });
  }],
  ["guard_receipt_money", async db => {
    const f = await receipt(db);
    const otherTenant = await restaurant(db);
    const { session } = await sitting(db, f.tenant);
    const otherOrder = await order(db, f.tenant);
    const account = await customer(db, f.tenant);
    for (const [column, replacement] of [
      ["amount", 101], ["restaurant_id", otherTenant.id], ["method", "card"],
      ["actor_email", "different@example.invalid"], ["order_id", otherOrder],
      ["session_id", session], ["account_id", account], ["stripe_payment_intent", `pi_${code()}`],
    ]) {
      await refused(db, "receipt money is immutable", () => db.query(
        `update payments set ${column} = $2 where id = $1 and account_id is null`, [f.payment, replacement]));
    }
    // A receipt without attributed lines can update both its tip and residual under its own allocator marker.
    await db.query("select set_config('tabletap.allocation_writer', '', true)");
    const pooled = await value(db, `insert into payments (restaurant_id, session_id, amount, tip, method, actor_email)
      values ($1, $2, 100, 0, 'cash', $3) returning id as value`, [f.tenant, session, actor]);
    await flush(db);
    await db.query("update payments set allocation_version = 1, unallocated_amount = 100 where id = $1 and account_id is null", [pooled]);
    await flush(db);
    const setTip = () => db.query("update payments set tip = 5, unallocated_tip = 5 where id = $1 and account_id is null", [pooled]);
    await db.query("select set_config('tabletap.allocating', $1, true)", [f.payment]);
    await refused(db, "receipt tip is immutable", setTip);
    await db.query("select set_config('tabletap.allocating', $1, true)", [pooled]);
    await setTip();
    await db.query("select set_config('tabletap.allocating', '', true)");
    await flush(db);
    assert.equal(await value(db, "select tip::int as value from payments where id = $1", [pooled]), 5);
  }],
  ["immutable_allocation", async db => {
    const f = await receipt(db, { cancelled: true });
    const result = await refund(db, f);
    await flush(db);
    for (const [table, id] of [["payment_allocations", f.allocation], ["refund_allocations", result.allocation]]) {
      await refused(db, "financial attribution is immutable", () => db.query(`update ${table} set amount = amount - 1 where id = $1`, [id]));
      await refused(db, "financial attribution is immutable", () => db.query(`delete from ${table} where id = $1`, [id]));
    }
  }],
  ["guard_refund_attempt_request_v1", async db => {
    const f = await receipt(db, { method: "card", cancelled: true });
    const { operation } = await refund(db, f);
    const attempt = await value(db, `insert into refund_attempts
      (restaurant_id, operation_id, amount, idempotency_key, stripe_account_id, stripe_payment_intent, currency)
      values ($1, $2, 40, $3, $4, $5, 'MXN') returning id as value`, [f.tenant, operation, code(), f.account, f.intent]);
    await flush(db);
    for (const [column, replacement] of [
      ["amount", 41], ["idempotency_key", code()], ["attempt_no", 2], ["currency", "USD"],
      ["stripe_account_id", `acct_${code()}`], ["stripe_payment_intent", `pi_${code()}`],
    ]) {
      await refused(db, "refund attempt request is immutable", () => db.query(
        `update refund_attempts set ${column} = $2 where id = $1`, [attempt, replacement]));
    }
    await refused(db, "refund attempts are financial evidence", () => db.query("delete from refund_attempts where id = $1", [attempt]));
    const providerId = `re_${code()}`;
    await db.query("update refund_attempts set stripe_refund_id = $2, succeeded_at = now(), provider_status = 'succeeded' where id = $1",
      [attempt, providerId]);
    await refused(db, "refund attempt request is immutable", () => db.query(
      "update refund_attempts set stripe_refund_id = null where id = $1", [attempt]));
    await refused(db, "refund attempt request is immutable", () => db.query(
      "update refund_attempts set succeeded_at = null where id = $1", [attempt]));
    assert.deepEqual(await row(db, "select amount::int, stripe_refund_id from refund_attempts where id = $1", [attempt]),
      { amount: 40, stripe_refund_id: providerId });
  }],
  ["check_return_header", async db => {
    const f = await receipt(db, { method: "card", cancelled: true });
    for (const mismatch of [
      { currency: "USD" }, { account: `acct_${code()}` }, { intent: `pi_${code()}` },
      { source: "cash", account: null, intent: null }, { source: "terminal", account: null, intent: null },
    ]) {
      await refused(db, "return source differs from its receipt", () => refund(db, f, mismatch));
    }
    const { operation } = await refund(db, f);
    await flush(db);
    assert.deepEqual(await row(db, "select currency, stripe_account_id, stripe_payment_intent from refund_operations where id = $1", [operation]),
      { currency: "MXN", stripe_account_id: f.account, stripe_payment_intent: f.intent });
  }],
];
