import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

// sweep-bills 6: a peso split with a paid part blocked collecting a separate
// dollar order at the same sitting, because the guard matched the sitting, not
// the orders. The guard and the cancel now look only at splits over the orders
// being collected.
const sql = readFileSync("supabase/schema.sql", "utf8");
const reviewed = sql.split("create or replace function public.collect_table_reviewed_v1(\n  p_restaurant uuid, p_table uuid, p_expected numeric, p_currency text,\n  p_amount numeric, p_tip numeric, p_method text, p_actor text, p_ref text\n)").at(-1)!.split("$$;")[0]!;

it("the split guard looks at splits over the collected orders, not the whole sitting", () => {
  const guard = reviewed.slice(reviewed.indexOf("from bill_splits b join bill_split_slots"), reviewed.indexOf("'outcome','split'"));
  expect(guard).toContain("b.order_ids && v_ids");
  expect(guard).not.toContain("b.session_id in");
});

it("the collection cancels only the splits over the collected orders", () => {
  const cancel = reviewed.slice(reviewed.indexOf("update bill_splits set status = 'cancelled'"));
  expect(cancel.split(";")[0]).toContain("order_ids && v_ids or cardinality(order_ids) = 0");
});
