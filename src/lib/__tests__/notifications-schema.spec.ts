import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

const sql = readFileSync("supabase/schema.sql", "utf8");

it("staff may only mark a notification read: table-level writes are revoked before the column grant", () => {
  const revoke = sql.indexOf("revoke insert, update, delete, truncate, references, trigger on notifications from authenticated;");
  expect(revoke).toBeGreaterThan(-1);
  expect(revoke).toBeLessThan(sql.indexOf("grant update (read_at) on notifications to authenticated;"));
});
