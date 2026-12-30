import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { WAITLIST_PHONE_POLL_MS, cleanPartySize, cleanWaitlistName, openTables, suggestTables, WAITLIST_NAME_MAX, type WaitlistBoard, type WaitlistEntry, type WaitlistTable } from "@/lib/waitlist";

const table = (label: string, seats: number | null, busy = false): WaitlistTable => ({ id: `t${label}`, label, seats, busy });
const group = (id: string, party: number, over: Partial<WaitlistEntry> = {}): WaitlistEntry => ({
  id, name: id, party, status: "waiting", created_at: "2026-12-28T20:00:00Z", called_at: null, table_id: null, phone: true, ...over,
});
const offers = (board: WaitlistBoard) => Object.fromEntries([...suggestTables(board)].map(([id, t]) => [id, t.label]));

describe("which table the app offers each group", () => {
  it("gives the first group that fits the smallest table that holds it", () => {
    expect(offers({ entries: [group("ana", 6), group("luis", 2), group("eva", 3)], tables: [table("1", 4), table("2", 2), table("3", 4)] }))
      .toEqual({ luis: "2", eva: "1" });
  });
  it("keeps the turn: a later group never takes the only table an earlier one fits", () => {
    expect(offers({ entries: [group("ana", 4), group("luis", 4)], tables: [table("1", 4)] })).toEqual({ ana: "1" });
  });
  it("never offers a busy table, one held for another group, or one without its seats", () => {
    const board = { entries: [group("ana", 2, { status: "called", table_id: "t1" }), group("luis", 2)],
      tables: [table("1", 2), table("2", 2, true), table("3", null)] };
    expect(offers(board)).toEqual({});
    expect(openTables(board).map(t => t.label)).toEqual(["3"]);
    // The group a table is held for can still be seated at it.
    expect(openTables(board, "ana").map(t => t.label)).toEqual(["1", "3"]);
  });
  it("lists tables the way they are read, 2 before 10", () => {
    expect(openTables({ entries: [], tables: [table("10", 2), table("2", 2)] }).map(t => t.label)).toEqual(["2", "10"]);
  });
});

describe("what a group may write", () => {
  it("cleans a name and refuses an empty one", () => {
    expect(cleanWaitlistName("  Ana\u0000\n  Ríos ")).toBe("Ana Ríos");
    expect(cleanWaitlistName("🎉".repeat(80))).toBe("🎉".repeat(WAITLIST_NAME_MAX));
    for (const bad of ["", " \t", null, 7, {}]) expect(cleanWaitlistName(bad)).toBeNull();
  });
  it("takes a whole number of people, one to ninety-nine", () => {
    expect([1, 99].map(cleanPartySize)).toEqual([1, 99]);
    for (const bad of [0, 100, 2.5, "2", null, NaN]) expect(cleanPartySize(bad)).toBeNull();
  });
});

it("has a waiting phone ask once a minute, and at once when it is looked at again", () => {
  expect(WAITLIST_PHONE_POLL_MS).toBe(60_000);
  const hook = readFileSync("src/hooks/useWaitlistPlace.ts", "utf8");
  expect(hook).toContain("WAITLIST_PHONE_POLL_MS, { pauseWhenHidden: true, refreshOnVisible: true");
});
