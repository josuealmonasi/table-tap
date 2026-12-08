import { describe, expect, it } from "vitest";
import { ticketTaker } from "@/lib/order-taker";

type Row = Record<string, unknown>;
function fakeDb(tables: Record<string, Row[]>, owner: { id: string; email: string } | null = null) {
  const from = (table: string) => {
    let rows = [...(tables[table] ?? [])];
    const q = {
      select: () => q,
      eq: (k: string, v: unknown) => { rows = rows.filter(r => r[k] === v); return q; },
      in: (k: string, vs: unknown[]) => { rows = rows.filter(r => vs.includes(r[k])); return q; },
      maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
      then: (ok: (v: { data: Row[]; error: null }) => unknown) => Promise.resolve({ data: rows, error: null }).then(ok),
    };
    return q;
  };
  const auth = { admin: { getUserById: async (id: string) => ({ data: { user: owner && owner.id === id ? owner : null } }) } };
  return { from, auth } as never;
}

describe("the ticket's Mesero / Cajero line (owner, 2026-12-08)", () => {
  const base = {
    restaurants: [{ id: "r", owner_id: "u-owner" }],
    staff: [{ restaurant_id: "r", email: "ana@x.mx", user_id: "u-ana" }],
    profiles: [{ user_id: "u-ana", full_name: "Ana Salazar" }, { user_id: "u-owner", full_name: "Diego Dueño" }],
  };
  it("a table's round prints its waiter by profile name", async () => {
    const db = fakeDb({ ...base, order_takers: [{ order_id: "o1", restaurant_id: "r", taker_email: "ana@x.mx" }] });
    expect(await ticketTaker(db, "r", [{ id: "o1", table_label: "M23" }])).toEqual({ kind: "waiter", name: "Ana Salazar" });
  });
  it("a counter sale rung by the owner prints the owner as cashier", async () => {
    const db = fakeDb({ ...base, order_takers: [{ order_id: "o2", restaurant_id: "r", taker_email: "diego@x.mx" }] }, { id: "u-owner", email: "diego@x.mx" });
    expect(await ticketTaker(db, "r", [{ id: "o2", table_label: null }])).toEqual({ kind: "cashier", name: "Diego Dueño" });
  });
  it("never prints an address: no profile name, no line", async () => {
    const db = fakeDb({ ...base, profiles: [], order_takers: [{ order_id: "o1", restaurant_id: "r", taker_email: "ana@x.mx" }] });
    expect(await ticketTaker(db, "r", [{ id: "o1", table_label: "M23" }])).toBeNull();
  });
  it("another restaurant's taker is never read", async () => {
    const db = fakeDb({ ...base, order_takers: [{ order_id: "o1", restaurant_id: "other", taker_email: "ana@x.mx" }] });
    expect(await ticketTaker(db, "r", [{ id: "o1", table_label: "M23" }])).toBeNull();
  });
});
