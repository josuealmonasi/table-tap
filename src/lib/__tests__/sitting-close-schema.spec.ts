import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

const sql = readFileSync("supabase/schema.sql", "utf8");
const firstFunction = (name: string) => sql.slice(sql.indexOf(`create or replace function public.${name}(`)).split(/\n\$\$;|\nend \$\$;|\nend; \$\$;/)[0];

it("a pay-now order still being paid keeps the sitting open, for a checkout page's life only", () => {
  expect(firstFunction("close_session_if_clear_v2")).toContain("and (status <> 'pending_payment' or created_at > now() - interval '35 minutes');");
});
