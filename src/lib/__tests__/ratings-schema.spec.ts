import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

const sql = readFileSync("supabase/schema.sql", "utf8");

it("diners see rating averages only for dishes they can see", () => {
  const fn = sql.slice(sql.indexOf("function public.dish_rating_stats")).split("$$;")[0];
  expect(fn).toContain("auth.role() = 'service_role' or exists (");
  expect(fn).toContain("mi.available and m.active");
});
