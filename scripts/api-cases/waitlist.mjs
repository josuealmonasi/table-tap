import { randomUUID } from "node:crypto";
import { MARK } from "../api-fixtures.mjs";
import { isolatedTable } from "../table-join-scenario.mjs";

// The waitlist: a phone joins with the key its QR carried, staff call it and
// sit it down, and only then does that phone have the table.

const NO_KEY = "0".repeat(32);
const NO_ENTRY = "00000000-0000-4000-8000-000000000000";

/** Switched on with the rotating QR for one case, then put back as it was. */
async function withWaitlist(f, enabled = true) {
  const r = f.restaurant.id;
  const table = f.admin.from("restaurant_waitlist_settings");
  const { data: was, error: unread } = await table.select("*").eq("restaurant_id", r).maybeSingle();
  if (unread) throw new Error(`could not read the waitlist switch: ${unread.message}`);
  const { error } = await f.admin.from("restaurant_waitlist_settings")
    .upsert({ restaurant_id: r, enabled, qr_mode: "rotating" }, { onConflict: "restaurant_id" });
  if (error) throw new Error(`could not switch the waitlist: ${error.message}`);
  return async () => {
    await f.admin.from("waitlist_entries").delete().eq("restaurant_id", r).like("name", `${MARK}%`);
    if (was) await f.admin.from("restaurant_waitlist_settings").upsert(was, { onConflict: "restaurant_id" });
    else await f.admin.from("restaurant_waitlist_settings").delete().eq("restaurant_id", r);
  };
}

async function currentKey(f) {
  const { data, error } = await f.admin.rpc("waitlist_key_v1", { p_restaurant: f.restaurant.id, p_at: new Date().toISOString() });
  if (error || !data?.key) throw new Error(`no waitlist key: ${error?.message ?? "empty"}`);
  return data.key;
}

/** Joined, called, seated, and let in to order: the whole evening of one group. */
async function walkThrough(f, response) {
  const { admin, who } = f;
  const { send, table } = f.waitRoom;
  const cookie = response.headers.get("set-cookie")?.split(";")[0] ?? "";
  if (!cookie) return "the phone was given no credential to be recognised by";
  const mine = `/api/waitlist?restaurantId=${f.restaurant.id}`;
  const stranger = await send(mine);
  if (stranger.body.place) return "a phone with no credential read somebody's place";
  const board = await send("/api/waitlist/board", "GET", null, who.waiter);
  const entry = board.body.board?.entries.find(e => e.name === f.waitName);
  if (!entry) return "the group is not on the staff list";
  if ("token_hash" in entry) return "the staff list carries a phone's credential";
  const kitchen = await send("/api/waitlist/board", "GET", null, who.kitchen);
  if (kitchen.status !== 200 || !kitchen.body.qr || kitchen.body.board) return "the kitchen did not get the QR alone";
  const body = { entryId: entry.id, tableId: table.id };
  if ((await send("/api/waitlist/board", "PATCH", { ...body, seat: true }, who.kitchen)).status !== 403) return "the kitchen seated a group";
  const bill = `/api/bill?restaurantId=${f.restaurant.id}&tableId=${table.id}`;
  if ((await send("/api/waitlist/board", "PATCH", { ...body, seat: false }, who.waiter)).status !== 200) return "the waiter could not call the group";
  const called = await send(mine, "GET", null, cookie);
  if (called.body.place?.status !== "called" || called.body.place.tableLabel !== table.label) return "the phone was not told its table is ready";
  if (called.body.place.tableUrl || (await send(bill, "GET", null, cookie)).status === 200) return "a group only called already has the table";
  if ((await send("/api/waitlist/board", "PATCH", { ...body, seat: true }, who.waiter)).status !== 200) return "the waiter could not seat the group";
  const seated = await send(mine, "GET", null, cookie);
  if (seated.body.place?.tableUrl !== `/r/${f.restaurant.id}/t/${table.id}`) return "the seated phone was not sent to its table";
  if ((await send(bill, "GET", null, cookie)).status !== 200) return "the seated phone cannot read its own table";
  if ((await send(bill)).status !== 403) return "another phone was let in with it";
  const again = await send("/api/waitlist/board", "DELETE", { entryId: entry.id, outcome: "no_show" }, who.waiter);
  if (again.status !== 409) return "a seated group could still be marked as never having come";
  const { data: row } = await admin.from("waitlist_entries").select("status, table_id").eq("id", entry.id).single();
  return (row?.status === "seated" && row.table_id === table.id) || "the group was not recorded at its table";
}

export function waitlistCases(fx) {
  const r = fx.restaurant.id;
  const join = { as: "diner", method: "POST", path: "/api/waitlist", headers: { cookie: "" } };
  return [
    { name: "GET /api/waitlist (no restaurant)", as: "diner", method: "GET", path: "/api/waitlist", expect: [400] },
    { ...join, name: "POST /api/waitlist (no name)", body: { restaurantId: r, name: "  ", party: 2, key: NO_KEY },
      expect: [400], expectError: /nombre|name/i },
    { ...join, name: "POST /api/waitlist (nobody in the group)", body: { restaurantId: r, name: `${MARK} none`, party: 0, key: NO_KEY },
      expect: [400] },
    { ...join, name: "POST /api/waitlist (a code that is not the current one)", arrange: f => withWaitlist(f),
      body: { restaurantId: r, name: `${MARK} old code`, party: 2, key: NO_KEY }, expect: [409], expectError: /código|code/i },
    { ...join, name: "POST /api/waitlist (switched off)", arrange: f => withWaitlist(f, false),
      body: async f => ({ restaurantId: r, name: `${MARK} off`, party: 2, key: await currentKey(f) }),
      expect: [409], expectError: /cerrada|closed/i },
    { ...join, name: "POST /api/waitlist (join, be called, be seated, order)",
      arrange: async f => {
        const restore = await withWaitlist(f);
        f.waitName = `${MARK} ${randomUUID().slice(0, 8)}`;
        f.waitRoom = await isolatedTable({ admin: f.admin, base: f.base, restaurantId: r });
        return async () => { await f.waitRoom.cleanup(); await restore(); };
      },
      body: async f => ({ restaurantId: r, name: f.waitName, party: 2, key: await currentKey(f) }),
      expect: [200],
      check: async (data, f, { response }) => data.place?.status === "waiting" ? await walkThrough(f, response) : "the phone has no place in line" },
    { name: "POST /api/waitlist/board (staff write a group down)", as: "cashier", method: "POST", path: "/api/waitlist/board",
      arrange: f => withWaitlist(f), body: { name: `${MARK} no phone`, party: 3 }, expect: [200] },
    { name: "PATCH /api/waitlist/board (a group that is not here)", as: "waiter", method: "PATCH", path: "/api/waitlist/board",
      body: { entryId: NO_ENTRY, tableId: NO_ENTRY, seat: true }, expect: [409] },
    { name: "DELETE /api/waitlist (a phone that never joined)", as: "diner", method: "DELETE", path: "/api/waitlist",
      headers: { cookie: "" }, body: { restaurantId: r }, expect: [400] },
  ];
}
