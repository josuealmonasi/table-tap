import { expect, it } from "vitest";
import { legacyLimitCurrencies, limitCurrencyOf } from "@/lib/account-limit-currency";
import type { SupabaseClient } from "@supabase/supabase-js";

function fakeDb(rows: { account_id: string; currency: string; created_at: string }[]) {
  const sorted = [...rows].sort((a, b) => b.created_at.localeCompare(a.created_at));
  const chain = { select: () => chain, eq: () => chain, in: () => chain, order: () => chain,
    range: (a: number, b: number) => Promise.resolve({ data: sorted.slice(a, b + 1), error: null }) };
  return { from: () => chain } as unknown as SupabaseClient;
}

it("takes each legacy account's latest charge currency, like account_charge_v3", async () => {
  const map = await legacyLimitCurrencies(fakeDb([
    { account_id: "a", currency: "MXN", created_at: "2026-01-01" },
    { account_id: "a", currency: "USD", created_at: "2026-06-01" },
    { account_id: "b", currency: "MXN", created_at: "2026-03-01" },
  ]), "r", ["a", "b", "c"]);
  expect(map.get("a")).toBe("USD");
  expect(map.get("b")).toBe("MXN");
  expect(limitCurrencyOf(null, map, "c")).toBeNull();
  expect(limitCurrencyOf("MXN", map, "a")).toBe("MXN");
});
