import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { actor, code, order, restaurant, row, value } from "./fixtures.mjs";

// The line at the door: who gets in it, what a phone may know, and that only a
// table given by staff opens ordering, on the one phone that waited.

const phone = () => createHash("sha256").update(randomUUID()).digest("hex");
const table = (db, tenant, seats = null) => value(db,
  "insert into restaurant_tables (restaurant_id, label, seats) values ($1, $2, $3) returning id as value", [tenant, code(), seats]);
const switchOn = (db, tenant, mode = "printed") => db.query(
  `insert into restaurant_waitlist_settings (restaurant_id, enabled, qr_mode) values ($1, true, $2)
   on conflict (restaurant_id) do update set enabled = true, qr_mode = $2`, [tenant, mode]);
const key = async (db, tenant, ago = "0 minutes") =>
  (await value(db, "select waitlist_key_v1($1, clock_timestamp() - $2::interval) as value", [tenant, ago])).key;
const join = (db, tenant, hash, given, { name = "Ana", party = 2, staff = null } = {}) =>
  value(db, "select join_waitlist_v1($1, $2, $3, $4, $5, $6) as value", [tenant, hash, name, party, given, staff]);
const read = (db, tenant, hash) => value(db, "select read_waitlist_phone_v1($1, $2) as value", [tenant, hash]);
const board = (db, tenant) => value(db, "select waitlist_board_v1($1) as value", [tenant]);
const place = (db, tenant, entry, at, seat, staff = actor) =>
  value(db, "select place_waitlist_v1($1, $2, $3, $4, $5) as value", [tenant, entry, at, seat, staff]);
const close = (db, tenant, { hash = null, entry = null, outcome = "left", staff = null }) =>
  value(db, "select close_waitlist_v1($1, $2, $3, $4, $5) as value", [tenant, hash, entry, outcome, staff]);

export const waitlistCases = [
  ["the waitlist takes a phone only with the QR shown now, on a tier that has it", async db => {
    const { id: tenant } = await restaurant(db);
    const mine = phone();
    assert.equal((await join(db, tenant, mine, "0".repeat(32))).outcome, "closed", "off until somebody turns it on");
    await switchOn(db, tenant);
    const printed = await key(db, tenant);
    assert.equal((await join(db, tenant, mine, "0".repeat(32))).outcome, "key");
    assert.equal((await join(db, tenant, mine, null)).outcome, "key");
    const first = await join(db, tenant, mine, printed);
    assert.equal(first.outcome, "joined");
    // Again, even with a dead key: the same place, not a second one.
    assert.deepEqual(await join(db, tenant, mine, null, { name: "Otra" }), first);
    // Renewed: the paper on the door stops working.
    await db.query("update restaurant_waitlist_settings set qr_key = replace(gen_random_uuid()::text, '-', '') where restaurant_id = $1", [tenant]);
    assert.equal((await join(db, tenant, phone(), printed)).outcome, "key");
    // The code that changes: this one and the one before it, and no older.
    await switchOn(db, tenant, "rotating");
    const [now, before, old] = [await key(db, tenant), await key(db, tenant, "5 minutes"), await key(db, tenant, "10 minutes")];
    assert.equal(new Set([now, before, old, printed]).size, 4);
    assert.equal((await join(db, tenant, phone(), now)).outcome, "joined");
    assert.equal((await join(db, tenant, phone(), before)).outcome, "joined");
    assert.equal((await join(db, tenant, phone(), old)).outcome, "key");
    // Another restaurant's code is no code here.
    const { id: other } = await restaurant(db);
    await switchOn(db, other);
    assert.equal((await join(db, tenant, phone(), await key(db, other))).outcome, "key");
    await db.query("update restaurants set plan = 'caja' where id = $1", [tenant]);
    assert.equal((await join(db, tenant, phone(), now)).outcome, "closed", "a tier without it");
  }],
  ["a waiting phone knows its own place, and only that", async db => {
    const { id: tenant } = await restaurant(db);
    await switchOn(db, tenant);
    const given = await key(db, tenant);
    const [a, b, c] = [phone(), phone(), phone()];
    for (const hash of [a, b, c]) await join(db, tenant, hash, given, { name: `Grupo ${hash.slice(0, 3)}`, party: 4 });
    assert.deepEqual([(await read(db, tenant, a)).ahead, (await read(db, tenant, b)).ahead, (await read(db, tenant, c)).ahead], [0, 1, 2]);
    assert.equal(await read(db, tenant, phone()), null);
    assert.equal(await close(db, tenant, { hash: b }), true);
    assert.equal(await close(db, tenant, { hash: b }), false);
    assert.equal(await read(db, tenant, b), null);
    assert.equal((await read(db, tenant, c)).ahead, 1);
    // The list the floor reads carries no phone's credential.
    const seen = JSON.stringify(await board(db, tenant));
    for (const hash of [a, b, c]) assert.ok(!seen.includes(hash));
    const { id: other } = await restaurant(db);
    assert.deepEqual((await board(db, other)).entries, []);
  }],
  ["seating a group opens its table for its phone, and for no other", async db => {
    const { id: tenant } = await restaurant(db);
    await switchOn(db, tenant);
    const given = await key(db, tenant);
    const [mine, theirs] = [phone(), phone()];
    const { id: entry } = await join(db, tenant, mine, given, { party: 3 });
    const { id: rival } = await join(db, tenant, theirs, given);
    const at = await table(db, tenant, 4), spare = await table(db, tenant, 2);

    assert.equal(await place(db, tenant, entry, at, false), "ok");
    let seen = await read(db, tenant, mine);
    assert.deepEqual([seen.status, seen.table_id], ["called", at]);
    // Called is not seated: nothing is open at the table yet.
    assert.equal(await value(db, "select count(*)::int as value from table_sessions where table_id = $1", [at]), 0);
    const { called_at: called } = await row(db, "select called_at from waitlist_entries where id = $1", [entry]);
    assert.equal(await place(db, tenant, rival, at, false), "held");
    assert.equal(await place(db, tenant, rival, at, true), "held");
    // Moved to another table, the clock of when they were first called stands.
    assert.equal(await place(db, tenant, entry, spare, false), "ok");
    assert.deepEqual((await row(db, "select called_at from waitlist_entries where id = $1", [entry])).called_at, called);
    assert.equal(await place(db, tenant, entry, at, true), "ok");

    seen = await read(db, tenant, mine);
    assert.deepEqual([seen.status, seen.table_id], ["seated", at]);
    const admitted = await value(db, "select read_table_admission_v1($1, $2, $3) as value", [tenant, at, mine]);
    assert.equal(admitted.status, "approved");
    assert.ok(!admitted.provisional, "staff sat it down, so it can pay at the end too");
    assert.notEqual((await value(db, "select read_table_admission_v1($1, $2, $3) as value", [tenant, at, theirs])).status, "approved");
    assert.equal(await place(db, tenant, entry, spare, false), "gone");
    assert.equal(await place(db, tenant, rival, at, false), "busy");
    // The sitting ends, and the phone may wait again another time.
    await db.query("update table_sessions set closed_at = clock_timestamp(), close_reason = 'paid' where table_id = $1", [at]);
    assert.equal(await read(db, tenant, mine), null);
    assert.equal((await join(db, tenant, mine, given)).outcome, "joined");
  }],
  ["a table with a party is not given away; one left behind is", async db => {
    const { id: tenant } = await restaurant(db);
    await switchOn(db, tenant);
    const at = await table(db, tenant, 4);
    const { id: entry } = await join(db, tenant, null, null, { name: "Sin teléfono", staff: actor });
    const open = (ago) => value(db, "insert into table_sessions (restaurant_id, table_id, opened_at) values ($1, $2, clock_timestamp() - $3::interval) returning id as value", [tenant, at, ago]);
    const shut = id => db.query("update table_sessions set closed_at = clock_timestamp(), close_reason = 'settled' where id = $1", [id]);
    const fresh = await open("5 minutes");
    assert.equal(await place(db, tenant, entry, at, true), "busy");
    await shut(fresh);
    const eating = await open("2 hours");
    await order(db, tenant, { table: at, session: eating });
    assert.equal(await place(db, tenant, entry, at, true), "busy");
    await db.query("update orders set status = 'cancelled' where session_id = $1", [eating]);
    // Two hours, nothing ordered: they left. Seating ends that sitting first.
    assert.equal(await place(db, tenant, entry, at, true), "ok");
    assert.deepEqual(await row(db, "select close_reason, closed_at is not null as closed from table_sessions where id = $1", [eating]), { close_reason: "expired", closed: true });
    // No phone waited, so nobody's phone was let in.
    assert.equal(await value(db, `select count(*)::int as value from table_session_members m join table_sessions s on s.id = m.session_id
      where s.table_id = $1`, [at]), 0);
  }],
  ["a group is only moved by its own restaurant, and a no-show frees the table", async db => {
    const { id: tenant } = await restaurant(db);
    const { id: other } = await restaurant(db);
    await switchOn(db, tenant); await switchOn(db, other);
    const mine = phone();
    const { id: entry } = await join(db, tenant, mine, await key(db, tenant));
    const { id: next } = await join(db, tenant, phone(), await key(db, tenant));
    const at = await table(db, tenant), elsewhere = await table(db, other);
    assert.equal(await place(db, tenant, entry, elsewhere, false), "table");
    assert.equal(await place(db, other, entry, elsewhere, false), "gone");
    assert.equal(await close(db, other, { entry, outcome: "removed", staff: actor }), false);
    assert.equal(await place(db, tenant, entry, at, false), "ok");
    assert.equal(await close(db, tenant, { entry, outcome: "no_show", staff: actor }), true);
    assert.equal((await read(db, tenant, mine)).status, "no_show");
    assert.equal(await place(db, tenant, next, at, false), "ok");
  }],
  ["a hundred groups fill the list, and names are gone after twelve hours", async db => {
    const { id: tenant } = await restaurant(db);
    await switchOn(db, tenant);
    await db.query(`insert into waitlist_entries (restaurant_id, name, party_size)
      select $1, 'Party ' || n, 2 from generate_series(1, 100) n`, [tenant]);
    assert.equal((await join(db, tenant, phone(), await key(db, tenant))).outcome, "full");
    await db.query("update waitlist_entries set created_at = clock_timestamp() - interval '13 hours' where restaurant_id = $1", [tenant]);
    assert.deepEqual((await board(db, tenant)).entries, []);
    await value(db, "select purge_waitlist_v1() as value", []);
    assert.equal(await value(db, "select count(*)::int as value from waitlist_entries where restaurant_id = $1", [tenant]), 0);
  }],
  ["a waiting phone looks every minute until somebody picks another step", async db => {
    const { id: tenant } = await restaurant(db);
    await switchOn(db, tenant);
    const set = seconds => db.query("update restaurant_waitlist_settings set phone_seconds = $2 where restaurant_id = $1", [tenant, seconds]);
    assert.equal(await value(db, "select phone_seconds as value from restaurant_waitlist_settings where restaurant_id = $1", [tenant]), 60);
    for (const good of [30, 90, 300]) await set(good);
    for (const bad of [0, 10, 45, 330]) {
      await db.query("savepoint step");
      await assert.rejects(set(bad), { code: "23514" });
      await db.query("rollback to savepoint step");
    }
  }],
];
