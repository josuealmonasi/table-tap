import { expect, it, vi } from "vitest";
import { tokenHash } from "@/lib/digest-recipients";
import { applyStockEmailLink } from "../recipients";

const token = "confirm-token";
const stopToken = "stop-token";

function fixture(status: string, ageDays = 0) {
  const row: Record<string, string | null> = {
    id: "rec1", restaurant_id: "r1", status, confirm_token_hash: tokenHash(token), stop_token: stopToken,
    confirm_sent_at: new Date(Date.now() - ageDays * 86_400_000).toISOString(), member_user_id: "member",
  };
  const update = vi.fn();
  const db = {
    from(table: string) {
      const target: Record<string, string | null> = table === "restaurants" ? { id: "r1", name: "Bistro" } : row;
      let matches = true;
      let change: object | undefined;
      const query = {
        select: () => query,
        eq(column: string, value: string) { matches &&= target[column] === value; return query; },
        gte(column: string, value: string) { matches &&= String(row[column]) >= value; return query; },
        update(value: object) { update(value); change = value; return query; },
        async maybeSingle() {
          if (!matches) return { data: null };
          if (change) Object.assign(target, change);
          return { data: target };
        },
      };
      return query;
    },
  } as unknown as Parameters<typeof applyStockEmailLink>[0];
  return { db, row, update };
}

it("keeps the stopped row and revokes its pending confirmation capability", async () => {
  const { db, row } = fixture("pending");
  expect(await applyStockEmailLink(db, "stop", stopToken)).toBe("Bistro");
  expect(row).toMatchObject({ id: "rec1", status: "stopped", confirm_token_hash: null, member_user_id: null });
  expect(await applyStockEmailLink(db, "confirm", token)).toBeNull();
  expect(row.status).toBe("stopped");
});

it.each([
  ["pending", 6, "Bistro", "confirmed"],
  ["pending", 8, null, "pending"],
  ["stopped", 1, null, "stopped"],
  ["confirmed", 1, null, "confirmed"],
] as const)("confirms only pending unexpired recipients (%s, %s days)", async (status, age, name, next) => {
  const { db, row } = fixture(status, age);
  expect(await applyStockEmailLink(db, "confirm", token)).toBe(name);
  expect(row.status).toBe(next);
});
