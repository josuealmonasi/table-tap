import { expect, it } from "vitest";
import { countRecoveryReview, RECOVERY_REVIEW_THRESHOLD, trackRecoveryFailures, type RecoveryContext } from "../job";

// Records each table's filter and answers a count for it.
function fakeDb(counts: Record<string, number>) {
  const filters: Record<string, string> = {};
  const db = {
    from: (table: string) => {
      const q = {
        select: () => q,
        eq: (column: string, value: unknown) => { filters[table] = `${column}=${value}`; return Promise.resolve({ count: counts[table], error: null }); },
        or: (expr: string) => { filters[table] = `or(${expr})`; return Promise.resolve({ count: counts[table], error: null }); },
      };
      return q;
    },
  };
  return { db: db as unknown as RecoveryContext["db"], filters };
}

it("counts failed saldo refund obligations with the stuck rows the admin reviews", async () => {
  const { db, filters } = fakeDb({ diner_checkouts: 1, refund_attempts: 0, refund_due_attempts: 0, saldo_fundings: 2,
    saldo_refund_obligations: 3, saldo_refunds: 4, saldo_refund_attempts: 5 });
  expect(await countRecoveryReview(db)).toBe(15);
  expect(filters.saldo_refunds).toBe("status=failed");
  expect(filters.saldo_refund_attempts).toBe(`recovery_failures=${RECOVERY_REVIEW_THRESHOLD}`);
  expect(filters.saldo_refund_obligations).toBe(`or(recovery_failures.eq.${RECOVERY_REVIEW_THRESHOLD},status.eq.failed)`);
  expect(filters.saldo_fundings).toBe(`recovery_failures=${RECOVERY_REVIEW_THRESHOLD}`);
});

it("flags a stuck saldo row with a plain update of recovery_failures only", async () => {
  const updates: Array<{ table: string; values: unknown }> = [];
  const db = {
    from: (table: string) => {
      const q = {
        update: (values: unknown) => { updates.push({ table, values }); return q; },
        eq: () => q, is: () => q, select: () => q,
        maybeSingle: () => Promise.resolve({ data: { id: "o" }, error: null }),
      };
      return q;
    },
  } as unknown as RecoveryContext["db"];
  const track = trackRecoveryFailures({ db } as RecoveryContext, "saldo_refund_obligations");
  expect(await track({ id: "o", restaurant_id: "r", created_at: "", recovery_failures: 2 }, true)).toBe(true);
  expect(updates).toEqual([{ table: "saldo_refund_obligations", values: { recovery_failures: 3 } }]);
});

it("counts a refund attempt's failures through the SQL, which alone may write that table", async () => {
  const calls: unknown[] = [];
  const db = { rpc: (name: string, args: unknown) => { calls.push([name, args]); return Promise.resolve({ data: true, error: null }); } };
  const track = trackRecoveryFailures({ db } as unknown as RecoveryContext, "saldo_refund_attempts");
  expect(await track({ id: "a", restaurant_id: "r", created_at: "", recovery_failures: 2 }, true)).toBe(true);
  expect(calls).toEqual([["saldo_count_attempt_failure_v1", { p_restaurant: "r", p_attempt: "a", p_previous: 2, p_next: 3 }]]);
});
