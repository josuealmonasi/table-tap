import { beforeEach, expect, it, vi } from "vitest";
import { supportDecision } from "@/lib/support-queue";

const { from, rpc } = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ from, rpc }) }));
vi.mock("@/lib/plan-server", () => ({ getPlan: async () => ({ limits: { allows_staff_discounts: true } }) }));
vi.mock("@/lib/stripe", () => ({ stripe: {} }));
vi.mock("next/server", () => ({ after: vi.fn() }));
const { readSupportQueue } = await import("@/lib/support-queue-read");

type Row = { id: string; created_at?: string } & Record<string, unknown>;
const created_at = "2026-12-01T10:00:00.123456+00:00";
const discount = { id: "d1", created_at, order_ids: ["o1"], code: "ABC-123", amount: 50, status: "pending" };
const orderRefund = { id: "r1", created_at, source: "stripe", status: "pending", currency: "MXN", amount: 1500 };
const due = { id: "p1", created_at, currency: "MXN", amount: 50 };
const coupon = { id: "c1", code: "ABC-123", staff_only: true, active: true, kind: "percent", value: 50,
  starts_at: null, ends_at: "2020-01-01T00:00:00Z", max_uses: null, uses_count: 0, min_subtotal: 0 };
let rows: Record<string, Row[]>;
let shrink: boolean;

beforeEach(() => {
  shrink = false;
  rows = {
    discount_requests: [], refunds_due: [], refund_operations: [],
    orders: [{ id: "o1", total: 100, status: "received" }],
    coupons: [coupon], restaurants: [{ id: "r", support_limit: 1000 }],
  };
  rpc.mockImplementation((_name, { p_ids }: { p_ids: string[] }) => ({
    order: () => ({ range: async () => ({ data: p_ids.map(operation_id => ({
      operation_id, outstanding_cents: 60000, unresolved: false,
    })), error: null }) }),
  }));
  from.mockImplementation((table: string) => {
    let start = 0, end = Infinity;
    let cursor: ((row: Row) => boolean) | undefined;
    let ids: string[] | undefined;
    const read = () => {
      const source = rows[table] ?? [];
      const data = source.filter(row => (!cursor || cursor(row)) && (!ids || ids.includes(row.id)))
        .slice(start, Math.min(end + 1, start + (shrink ? 2 : 1000)));
      if (shrink && source.length === 3 && data.length === 2) source.shift();
      return { data, error: null };
    };
    const q = {
      select: () => q, eq: () => q, neq: () => q, is: () => q, order: () => q, range: (a: number, b: number) => {
        start = a; end = b; return q;
      },
      in: (_column: string, values: string[]) => { ids = values; return q; },
      limit: (size: number) => { end = size - 1; return q; },
      or: (filter: string) => {
        const match = /^created_at\.gt\.([^,]+),and\(created_at\.eq\.([^,]+),id\.gt\.([^)]+)\)$/.exec(filter);
        if (match) {
          const [, after, tied, id] = match;
          cursor = row => row.created_at! > after || (row.created_at === tied && row.id > id);
        }
        return q;
      },
      ilike: () => q, maybeSingle: async () => ({ data: read().data[0] ?? null, error: null }),
      single: async () => ({ data: read().data[0], error: null }),
      then: (resolve: (result: ReturnType<typeof read>) => unknown) => Promise.resolve(read()).then(resolve),
    };
    return q;
  });
});

it("uses the original refund amount for eligibility and keeps the outstanding balance", async () => {
  rows.refund_operations = [orderRefund];
  const { items, limit } = await readSupportQueue("r", "MXN");
  expect(supportDecision(items[0], limit)).toBe("overLimit");
  expect(items[0]).toMatchObject({ amount: 1500, outstandingAmount: 600 });
});

it("reads the expiry blocker for a pending discount that Support may still reject", async () => {
  rows.discount_requests = [discount];
  const { items, limit } = await readSupportQueue("r", "MXN");
  expect(items[0]).toMatchObject({ kind: "discount", approvalBlocker: "coupon.expired" });
  expect(supportDecision(items[0], limit)).toBe("decide");
});

it("keeps the next row from each source after the first page shrinks, including timestamp ties", async () => {
  shrink = true;
  rows.discount_requests = [1, 2, 3].map(n => ({ ...discount, id: `d${n}` }));
  rows.refunds_due = [1, 2, 3].map(n => ({ ...due, id: `p${n}` }));
  rows.refund_operations = [1, 2, 3].map(n => ({ ...orderRefund, id: `r${n}` }));
  const { items } = await readSupportQueue("r", "MXN");
  expect(items.map(item => item.id)).toEqual(["d1", "d2", "d3", "p1", "p2", "p3", "r1", "r2", "r3"]);
});
