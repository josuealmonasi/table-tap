import assert from "node:assert/strict";
import { flush, refused, value } from "./fixtures.mjs";
import { till } from "./saldo-loads.mjs";
import { desk, onlineLoad, refund, settle, answer } from "./saldo-refunds-fixtures.mjs";

// Saldo, PR 5c: the restaurant's own terminal. A top-up charged there reaches the
// bank with the day's card sales, and one given back there comes out of it.

const ledger = async (db, f, currency = "MXN") => (await db.query(
  "select id, payment_id, amount, returned_at is not null as returned, created_at::date as charged, returned_at::date as given from terminal_deposit_ledger_v1($1, $2) order by returned_at nulls first, amount",
  [f.tenant, currency])).rows;
const today = db => value(db, "select (now() at time zone 'America/Mexico_City')::date::text as value");
const mark = (db, f, day) => value(db, "select record_terminal_deposit_v1($1, $2, 'MXN', 0, null, 'owner') as value", [f.tenant, day]);
const pay = async (db, f) => {
  await db.query("update restaurants set terminal_fee_pct = 10, timezone = 'America/Mexico_City' where id = $1", [f.tenant]);
  return await today(db);
};

export const saldoTerminalCases = [
  ["saldo_terminal_top_up_is_in_the_deposit_with_its_fee", async db => {
    const f = await desk(db);
    const day = await pay(db, f);
    await till(db, f.tenant, f.card, 10000, { rail: "terminal", cashier: f.manager, ref: "VOUCHER-1" });
    await onlineLoad(db, f, 7000);
    await flush(db);
    assert.deepEqual((await ledger(db, f)).map(r => [Number(r.amount), r.returned]), [[100, false]], "an online top-up never touches the terminal");
    assert.deepEqual(await ledger(db, f, "USD"), []);
    assert.equal(Number((await mark(db, f, day)).expected), 90);
  }],
  ["saldo_terminal_refund_the_same_day_gives_back_the_fee_too", async db => {
    const f = await desk(db);
    const day = await pay(db, f);
    const load = await till(db, f.tenant, f.card, 10000, { rail: "terminal", cashier: f.manager, ref: "VOUCHER-1" });
    await refund(db, f, load.funding_id, 4000, { ref: "RETURN-1" });
    await flush(db);
    assert.deepEqual((await ledger(db, f)).map(r => [Number(r.amount), r.returned, r.payment_id]),
      [[100, false, load.funding_id], [40, true, load.funding_id]]);
    assert.equal(Number((await mark(db, f, day)).expected), 54);
  }],
  ["saldo_online_top_up_given_back_on_the_terminal_is_debited_whole", async db => {
    const f = await desk(db);
    const day = await pay(db, f);
    const load = await onlineLoad(db, f, 5000);
    const given = await refund(db, f, load.funding_id, 5000);
    await answer(db, f, load, given.attempt_id, "failed");
    await settle(db, f, given, "terminal", { ref: "RETURN-1" });
    await till(db, f.tenant, f.card, 10000, { rail: "terminal", cashier: f.manager, ref: "VOUCHER-1" });
    await flush(db);
    const [, back] = await ledger(db, f);
    assert.deepEqual([Number(back.amount), back.payment_id, back.charged < back.given], [50, null, true]);
    // 100 less its 10% fee, less the whole 50: no terminal fee was ever paid on it.
    assert.equal(Number((await mark(db, f, day)).expected), 40);
  }],
  ["saldo_top_up_never_reuses_a_return_reference", async db => {
    const f = await desk(db);
    const load = await till(db, f.tenant, f.card, 10000, { rail: "terminal", cashier: f.manager, ref: "VOUCHER-1" });
    await refund(db, f, load.funding_id, 4000, { ref: "RETURN-1" });
    await refused(db, "saldo_refused:terminal_ref_used", () =>
      till(db, f.tenant, f.card, 1000, { rail: "terminal", cashier: f.manager, ref: "RETURN-1" }));
    await till(db, f.tenant, f.card, 1000, { rail: "terminal", cashier: f.manager, ref: "VOUCHER-2" });
    await flush(db);
  }],
];
