import assert from "node:assert/strict";
import { code, flush, value } from "./fixtures.mjs";
import { balance } from "./saldo-fixtures.mjs";
import { openShift, owedLoad, till } from "./saldo-loads.mjs";
import { answer, desk, onlineLoad, refund, settle } from "./saldo-refunds-fixtures.mjs";
import { dashboard, refundId } from "./saldo-disputes-fixtures.mjs";

// Saldo, PR 5c: what the restaurant owes, by date. Opening plus movements is closing.

const now = db => value(db, "select clock_timestamp()::text as value");
const read = (db, tenant, from, to) => value(db, "select saldo_balance_report_v1($1, $2, $3) as value", [tenant, from, to]);
const KINDS = ["loads", "bonuses", "spends", "returns", "refunds", "clawbacks"];
/** The period's movements by kind, checking on the way that they explain the closing balance. */
function moves(report) {
  const total = Object.fromEntries(KINDS.map(k => [k, report.days.reduce((sum, d) => sum + d[k], 0)]));
  assert.equal(report.opening_cents + KINDS.reduce((sum, k) => sum + total[k], 0), report.closing_cents);
  return Object.fromEntries(KINDS.filter(k => total[k] !== 0).map(k => [k, total[k]]));
}

export const saldoReportCases = [
  ["saldo_report_opening_plus_movements_is_closing_in_every_period", async db => {
    const f = await desk(db);
    const start = await now(db);
    await openShift(db, f.tenant);
    const cash = await till(db, f.tenant, f.card, 10000, { cashier: f.manager });
    const online = await onlineLoad(db, f, 5000);
    const middle = await now(db);
    await refund(db, f, cash.funding_id, 3000);
    await dashboard(db, f, online, refundId(), 2000);
    await flush(db);
    const end = await now(db);
    const first = await read(db, f.tenant, start, middle), second = await read(db, f.tenant, middle, end), whole = await read(db, f.tenant, start, end);
    assert.deepEqual([first.opening_cents, moves(first), first.closing_cents], [0, { loads: 15000 }, 15000]);
    assert.deepEqual([second.opening_cents, moves(second), second.closing_cents], [15000, { refunds: -3000, clawbacks: -2000 }, 10000]);
    assert.deepEqual([moves(whole), whole.closing_cents], [{ loads: 15000, refunds: -3000, clawbacks: -2000 }, 10000]);
    assert.equal(whole.closing_cents, (await balance(db, f.tenant, f.card.id)).posted_cents, "the report is the balance customers see");
    assert.equal(whole.closing_paid_cents, 10000);
  }],
  ["saldo_report_lists_money_still_owed_until_it_arrives", async db => {
    const f = await desk(db);
    const start = await now(db);
    const load = await onlineLoad(db, f, 5000);
    const given = await refund(db, f, load.funding_id, 5000);
    const sent = await now(db);
    assert.equal((await read(db, f.tenant, start, sent)).owed_now_cents, 5000, "sent to Stripe, not there yet");
    await answer(db, f, load, given.attempt_id, "failed");
    assert.equal((await read(db, f.tenant, start, await now(db))).owed_now_cents, 5000, "failed is still owed");
    await settle(db, f, given, "terminal", { ref: `R-${code()}` });
    await flush(db);
    const after = await read(db, f.tenant, start, await now(db));
    assert.deepEqual([after.closing_cents, after.owed_now_cents], [0, 0]);
    assert.equal((await read(db, f.tenant, start, sent)).owed_now_cents, 0, "as of now, whatever the period");
    await owedLoad(db, f.tenant, f.card, 7000);
    const captured = await read(db, f.tenant, start, await now(db));
    assert.deepEqual([captured.closing_cents, captured.owed_now_cents], [0, 7000], "a captured top-up that never reached the balance");
  }],
  ["saldo_report_days_are_the_restaurants_and_the_books_are_its_own", async db => {
    const f = await desk(db), other = await desk(db);
    await db.query("update restaurants set timezone = 'Pacific/Kiritimati' where id = $1", [f.tenant]);
    const start = await now(db);
    await onlineLoad(db, f, 5000);
    await onlineLoad(db, other, 900);
    const end = await now(db);
    const mine = await read(db, f.tenant, start, end);
    assert.equal(mine.closing_cents, 5000);
    assert.equal(mine.days[0].day, await value(db, "select (clock_timestamp() at time zone 'Pacific/Kiritimati')::date::text as value"));
    for (const [from, to] of [[end, start], [start, null], ["2020-01-01", "2026-01-01"]]) {
      await db.query("savepoint bad_period");
      await assert.rejects(read(db, f.tenant, from, to), /bad period/);
      await db.query("rollback to savepoint bad_period");
    }
  }],
];
