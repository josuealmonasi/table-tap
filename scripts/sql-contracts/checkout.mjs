import assert from "node:assert/strict";
import { checkout, code, order, refused, restaurant, row, value } from "./fixtures.mjs";

async function coupon(db, tenant) {
  return row(db, `insert into coupons (restaurant_id, code, kind, value)
    values ($1, $2, 'fixed', 10) returning id, code`, [tenant, code()]);
}

function redeem(db, tenant, voucher, sale, confirmed = false) {
  return value(db, `insert into coupon_redemptions (restaurant_id, coupon_id, order_id, code, amount, confirmed_at)
    values ($1, $2, $3, $4, 10, case when $5 then now() end) returning id as value`,
  [tenant, voucher.id, sale, voucher.code, confirmed]);
}

function binding(db, redemption) {
  return row(db, "select checkout_attempt_id, confirmed_at is not null as confirmed from coupon_redemptions where id = $1", [redemption]);
}

export const cases = [
  ["bind_diner_coupon", async db => {
    const { id: tenant } = await restaurant(db);
    const sale = await order(db, tenant, { status: "pending_payment" });
    const otherSale = await order(db, tenant, { status: "pending_payment" });
    const voucher = await coupon(db, tenant);
    const pending = await redeem(db, tenant, voucher, sale);
    const confirmed = await redeem(db, tenant, await coupon(db, tenant), sale, true);
    const unrelated = await redeem(db, tenant, voucher, otherSale);
    const attempt = await checkout(db, tenant, sale, { session: null });
    assert.deepEqual(await binding(db, pending), { checkout_attempt_id: null, confirmed: false });

    await db.query("update diner_checkouts set stripe_session_id = $2 where id = $1", [attempt, `cs_${code()}`]);
    assert.deepEqual(await binding(db, pending), { checkout_attempt_id: attempt, confirmed: false });
    await checkout(db, tenant, sale);
    assert.deepEqual(await binding(db, pending), { checkout_attempt_id: attempt, confirmed: false });
    assert.deepEqual(await binding(db, confirmed), { checkout_attempt_id: null, confirmed: true });
    assert.deepEqual(await binding(db, unrelated), { checkout_attempt_id: null, confirmed: false });
  }],
  ["bind_redemption_checkout", async db => {
    const { id: tenant } = await restaurant(db);
    const voucher = await coupon(db, tenant);
    const sale = await order(db, tenant, { status: "pending_payment" });
    const expiredSale = await order(db, tenant, { status: "pending_payment" });
    await checkout(db, tenant, sale, { created: "2025-03-01T00:00:00Z" });
    const paid = await checkout(db, tenant, sale, { status: "paid", created: "2025-03-02T00:00:00Z" });
    await checkout(db, tenant, expiredSale, { status: "expired" });
    assert.deepEqual(await binding(db, await redeem(db, tenant, voucher, sale)),
      { checkout_attempt_id: paid, confirmed: true });
    await refused(db, "checkout_expired", () => redeem(db, tenant, voucher, expiredSale));
    assert.equal(await value(db, "select count(*)::int as value from coupon_redemptions where order_id = $1", [expiredSale]), 0);
  }],
];
