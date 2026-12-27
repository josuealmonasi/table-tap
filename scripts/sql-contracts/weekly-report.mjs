import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { actor, code, restaurant, row, value } from "./fixtures.mjs";

// The weekly report: who gets one, once, and what its figures count.

const person = async db => (await row(db,
  `insert into auth.users (id, email, aud, role, email_confirmed_at)
   values (gen_random_uuid(), $1, 'authenticated', 'authenticated', now()) returning id`, [`${randomUUID()}@example.invalid`])).id;
const own = (db, tenant, user) => db.query("update restaurants set owner_id = $2 where id = $1", [tenant, user]);
const hire = (db, tenant, user, role) => db.query("insert into staff (restaurant_id, user_id, email, role) values ($1, $2, $3, $4)",
  [tenant, user, `${randomUUID()}@example.invalid`, role]);
const choose = (db, tenant, user, on) => value(db, "select set_weekly_report_v1($1, $2, $3) as value", [tenant, user, on]);
const receives = (db, tenant) => value(db,
  "select coalesce(array_agg(user_id::text order by user_id), '{}') as value from weekly_report_recipients where restaurant_id = $1", [tenant]);
const queue = (db, tenant, user) => row(db,
  "insert into weekly_reports (restaurant_id, user_id, week_start) values ($1, $2, '2026-12-14') returning id", [tenant, user]);
const claim = (db, id) => value(db, "select claim_weekly_report_v1($1) as value", [id]);
const finish = (db, id, attempt, outcome) => value(db, "select finish_weekly_report_v1($1, $2, $3, 'x') as value", [id, attempt, outcome]);
const read = (db, id) => row(db, "select * from weekly_reports where id = $1", [id]);

export const weeklyReportCases = [
  ["the weekly report goes to the owner, and to a manager who asked for it", async db => {
    const { id: tenant } = await restaurant(db);
    const [owner, manager, waiter] = [await person(db), await person(db), await person(db)];
    await own(db, tenant, owner);
    await hire(db, tenant, manager, "manager");
    await hire(db, tenant, waiter, "waiter");
    assert.deepEqual(await receives(db, tenant), [owner]);
    assert.equal(await choose(db, tenant, manager, true), true);
    assert.deepEqual(await receives(db, tenant), [owner, manager].sort());
    assert.equal(await choose(db, tenant, waiter, true), false, "a waiter cannot turn it on");
    assert.equal(await choose(db, tenant, owner, false), true);
    assert.deepEqual(await receives(db, tenant), [manager]);
    // Gone from the team, gone from the list; the link in an old email still answers.
    await db.query("delete from staff where restaurant_id = $1 and user_id = $2", [tenant, manager]);
    assert.deepEqual(await receives(db, tenant), []);
    assert.equal(await choose(db, tenant, manager, false), true);
    assert.equal(await choose(db, tenant, manager, true), false);
    await choose(db, tenant, owner, true);
    await db.query("update restaurants set suspended_at = now(), suspended_reason = 'other', suspended_by = 'test' where id = $1", [tenant]);
    assert.deepEqual(await receives(db, tenant), []);
  }],
  ["a weekly report is claimed once and an unknown answer is never sent again", async db => {
    const { id: tenant } = await restaurant(db);
    const owner = await person(db);
    await own(db, tenant, owner);
    const { id } = await queue(db, tenant, owner);
    assert.equal(await claim(db, id), 1);
    assert.equal(await claim(db, id), null, "another run already has it");
    assert.equal(await finish(db, id, 2, "sent"), false, "an answer for another attempt");
    assert.equal(await finish(db, id, 1, "retry"), true);
    const waiting = await read(db, id);
    assert.equal(waiting.status, "pending");
    assert.ok(waiting.next_attempt_at > new Date(), "it waits before the next try");
    assert.equal(await claim(db, id), 2);
    await db.query("update weekly_reports set claimed_at = now() - interval '11 minutes' where id = $1", [id]);
    await db.query("select queue_weekly_reports_v1()");
    assert.equal((await read(db, id)).status, "uncertain");
    assert.equal(await claim(db, id), null);
    // Refused six times: it stops trying.
    await db.query("update weekly_reports set status = 'pending', attempts = 5 where id = $1", [id]);
    assert.equal(await claim(db, id), 6);
    await finish(db, id, 6, "retry");
    assert.equal((await read(db, id)).status, "failed");
  }],
  ["a weekly report stopped or grown old before it left is not sent", async db => {
    const { id: tenant } = await restaurant(db);
    const [owner, manager] = [await person(db), await person(db)];
    await own(db, tenant, owner);
    await hire(db, tenant, manager, "manager");
    await choose(db, tenant, manager, true);
    const [mine, theirs] = [await queue(db, tenant, owner), await queue(db, tenant, manager)];
    await choose(db, tenant, manager, false);
    assert.equal(await claim(db, theirs.id), null, "stopped after it was written down");
    await db.query("update weekly_reports set created_at = now() - interval '3 days' where id = $1", [mine.id]);
    await db.query("select queue_weekly_reports_v1()");
    assert.equal((await read(db, theirs.id)).status, "skipped");
    assert.equal((await read(db, mine.id)).status, "failed");
  }],
  ["the week's visit cards: came back, first time, rewards", async db => {
    const { id: tenant } = await restaurant(db);
    const card = () => value(db, "insert into loyalty_cards (restaurant_id, code, goal) values ($1, $2, 5) returning id as value", [tenant, code()]);
    const visit = (id, day) => db.query(
      "insert into loyalty_visits (card_id, restaurant_id, visit_day, actor_email) values ($1, $2, $3, $4)", [id, tenant, day, actor]);
    const [regular, twice, fresh, away] = [await card(), await card(), await card(), await card()];
    await visit(regular, "2026-11-30"); await visit(regular, "2026-12-15");
    await visit(twice, "2026-12-14"); await visit(twice, "2026-12-20");
    await visit(fresh, "2026-12-16"); await visit(fresh, "2026-12-21");
    await visit(away, "2026-12-13");
    await db.query(`insert into loyalty_redemptions (card_id, restaurant_id, visits_used, reward, actor_email, created_at)
      values ($1, $2, 1, 'Café', $3, '2026-12-20T18:00:00Z'), ($1, $2, 1, 'Café', $3, '2026-12-22T18:00:00Z')`, [regular, tenant, actor]);
    assert.deepEqual({ ...await row(db, "select * from weekly_regulars_v1($1, '2026-12-14', '2026-12-21')", [tenant]) },
      { returning_cards: 2, new_cards: 1, rewards: 1 });
  }],
];
