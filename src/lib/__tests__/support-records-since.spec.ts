import { expect, it, vi } from "vitest";

// sweep-support 15: an owner removes a co-owner and later invites someone else
// as Support on the same shared mailbox. "Your history" filtered by email only,
// so the new login read the former co-owner's staff changes.
const calls = vi.hoisted(() => [] as { table: string; method: string; args: unknown[] }[]);
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (table: string) => {
      const q: Record<string, unknown> = {};
      for (const method of ["select", "eq", "gte", "order"]) q[method] = (...args: unknown[]) => { calls.push({ table, method, args }); return q; };
      q.limit = async () => ({ data: [], error: null });
      q.range = async () => ({ data: [], error: null });
      q.maybeSingle = async () => ({ data: table === "staff" ? { created_at: "2026-12-01T10:00:00Z" } : null, error: null });
      return q;
    },
  }),
}));
vi.mock("@/lib/disputes/read", () => ({ readDisputes: async () => ({ cases: [] }) }));
import { readSupportRecords } from "@/lib/support-records-read";

it("shows a Support login's own activity only from when that login joined", async () => {
  await readSupportRecords("r1", "shared@example.com", "u-new");
  expect(calls).toContainEqual({ table: "staff", method: "eq", args: ["user_id", "u-new"] });
  expect(calls).toContainEqual({ table: "user_logs", method: "gte", args: ["created_at", "2026-12-01T10:00:00Z"] });
});
