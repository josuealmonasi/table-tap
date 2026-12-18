import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { flush, order, refused, value } from "./fixtures.mjs";
import { bonus, debit, digest, figures, key, load, login, post, reserve } from "./saldo-fixtures.mjs";
import { cancel, complete, credits, giveBack, lots } from "./saldo-returns-fixtures.mjs";
import { quoteBill, settle, wallet } from "./saldo-spend.mjs";

// Saldo, PR 5a: the customer gets their value back whatever happened to the
// account since the sale, a frozen account never spends it, and a refund and
// its credit exist only together. The returns themselves: saldo-returns.mjs.

/** A sale of 100.00 paid whole with the balance. */
async function paid(db, f) {
  const id = await order(db, f.tenant);
  await settle(db, f, await quoteBill(db, f, [id]));
  await flush(db);
  return id;
}

const freeze = (db, f) => value(db, "select saldo_freeze_v1($1, $2, $3, 'Customer reported the card lost', $4) as value",
  [f.tenant, f.card.id, f.owner, key()]);

export const saldoReturnSafetyCases = [
  ["saldo_return_to_a_frozen_account_is_held_then_spent_by_its_new_card", async db => {
    const f = await wallet(db, 10000);
    const id = await paid(db, f);
    const manager = await login(db, f.tenant, "manager");
    await freeze(db, f);
    await cancel(db, f, id);
    await flush(db);
    assert.equal((await figures(db, f.tenant, f.card.id)).posted, 10000);
    await refused(db, "saldo_refused:frozen", () => debit(db, f.tenant, f.card.id, f.card.digest, 100));
    await value(db, "select saldo_reissue_card_v1($1, $2, $3, $4, 'Ticket F-1042', 'Card lost; claimant showed the receipt', $5) as value",
      [f.tenant, f.card.id, f.owner, manager, key()]);
    await refused(db, "saldo_refused:credential", () => debit(db, f.tenant, f.card.id, f.card.digest, 100));
    assert.equal((await debit(db, f.tenant, f.card.id, await digest(db, f.card.card), 10000)).amount_cents, 10000);
  }],
  ["saldo_return_after_the_card_was_reissued_reaches_the_same_account", async db => {
    const f = await wallet(db, 10000);
    const id = await paid(db, f);
    const manager = await login(db, f.tenant, "manager");
    await freeze(db, f);
    await value(db, "select saldo_reissue_card_v1($1, $2, $3, $4, 'Ticket F-1042', 'Card lost; claimant showed the receipt', $5) as value",
      [f.tenant, f.card.id, f.owner, manager, key()]);
    await complete(db, id);
    await giveBack(db, f, id, 10000);
    await flush(db);
    await refused(db, "saldo_refused:credential", () => debit(db, f.tenant, f.card.id, f.card.digest, 100));
    assert.equal((await debit(db, f.tenant, f.card.id, await digest(db, f.card.card), 10000)).amount_cents, 10000);
  }],
  ["saldo_return_after_the_card_was_removed_is_kept_and_blocks_deletion", async db => {
    const f = await wallet(db, 10000);
    const id = await paid(db, f);
    await db.query("delete from loyalty_cards where id = $1", [f.card.card]);
    await cancel(db, f, id);
    await flush(db);
    assert.deepEqual(await lots(db, f), [["paid", 10000]]);
    assert.equal((await value(db, "select admin_delete_restaurant($1, true) as value", [f.tenant])).outcome, "saldo");
    await refused(db, "saldo_refused:restaurant_has_balance", () => db.query("delete from restaurants where id = $1", [f.tenant]));
  }],
  ["saldo_return_may_pass_the_cap_which_only_blocks_new_value", async db => {
    const f = await wallet(db, 100000);
    await load(db, f.tenant, f.card.id, 90000);
    const id = await paid(db, f);
    const first = await reserve(db, f.tenant, f.card.id, 5000);
    const second = await reserve(db, f.tenant, f.card.id, 5000);
    await bonus(db, f.tenant, f.card.id, 10000);
    await post(db, f.tenant, first.reservation_id);
    // 1,950 posted and 50 pending fill the MX$2,000 cap; the returned 100 goes back anyway.
    await cancel(db, f, id);
    await flush(db);
    assert.equal((await figures(db, f.tenant, f.card.id)).posted, 205000);
    await refused(db, "saldo_refused:cap_balance", () => bonus(db, f.tenant, f.card.id, 100));
    // A top-up that now finds no room is refused (PR 3 refunds it): never out of the returned value.
    await refused(db, "saldo_refused:cap_balance", () => post(db, f.tenant, second.reservation_id));
    assert.deepEqual(await credits(db, f), [{ cents: 10000, paid: 10000, bonus: 0 }]);
    assert.equal((await debit(db, f.tenant, f.card.id, f.card.digest, 205000)).amount_cents, 205000);
  }],
  ["saldo_return_does_not_ask_whether_saldo_is_still_offered", async db => {
    const f = await wallet(db, 20000);
    const first = await paid(db, f);
    const second = await paid(db, f);
    await value(db, "select saldo_configure_v1($1, $2, false, null, $3) as value", [f.tenant, f.owner, key()]);
    await cancel(db, f, first);
    await db.query("update restaurants set plan = 'carta' where id = $1", [f.tenant]);
    await cancel(db, f, second);
    await flush(db);
    assert.equal((await figures(db, f.tenant, f.card.id)).posted, 20000);
  }],
  ["saldo_refund_and_its_credit_exist_only_together", async db => {
    const f = await wallet(db, 10000);
    const id = await paid(db, f);
    await complete(db, id);
    const { adjustment } = await giveBack(db, f, id, 5000);
    await flush(db);
    // A writer that refunds saldo money and forgets the credit, whatever it calls the source.
    for (const source of ["saldo", "terminal", "cash"]) {
      await refused(db, "saldo_refused:return_unmatched", async () => {
        const operation = await value(db, `insert into refund_operations (restaurant_id, adjustment_id, source, amount, tip, currency)
          values ($1, $2, $3, 10, 0, 'MXN') returning id as value`, [f.tenant, adjustment, source]);
        await db.query(`insert into refund_allocations (restaurant_id, operation_id, allocation_id, amount, tip)
          select $1, $2, a.id, 10, 0 from payment_allocations a where a.order_id = $3`, [f.tenant, operation, id]);
        await db.query("set constraints saldo_check_return_link immediate");
      });
    }
    // A credit nobody refunded.
    await refused(db, "saldo_refused:return_unmatched", () => db.query(`insert into saldo_entries (restaurant_id, account_id, kind,
        amount_cents, delta_cents, paid_delta_cents, bonus_delta_cents, source_type, source_ref, spend_entry_id, client_key, request_hash)
      select restaurant_id, account_id, 'return', 100, 100, 100, 0, 'refund_allocation', $2, id, $3, 'x'
        from saldo_entries where account_id = $1 and kind = 'spend'`, [f.card.id, randomUUID(), key()]));
    await giveBack(db, f, id, 5000);
    await flush(db);
    await refused(db, "saldo ledger rows are immutable", () => db.query("delete from saldo_lot_returns where account_id = $1", [f.card.id]));
    assert.equal((await figures(db, f.tenant, f.card.id)).posted, 10000);
    // Spent again, the books settle and the restaurant deletes with all of them.
    await debit(db, f.tenant, f.card.id, f.card.digest, 10000);
    await flush(db);
    await db.query("delete from restaurants where id = $1", [f.tenant]);
    assert.equal(await value(db, "select count(*)::int as value from saldo_lot_returns where account_id = $1", [f.card.id]), 0);
  }],
];
