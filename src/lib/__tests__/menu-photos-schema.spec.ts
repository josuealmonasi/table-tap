import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

const sql = readFileSync("supabase/schema.sql", "utf8");

it("nobody lists the menu bucket; photos are served by public URL", () => {
  expect(sql).toContain(`drop policy if exists "menu images are public to read" on storage.objects;`);
  expect(sql).not.toMatch(/create policy "menu images are public to read"/);
});
