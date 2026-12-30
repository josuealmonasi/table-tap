import { randomUUID } from "node:crypto";

export interface PrintJob extends Record<string, unknown> {
  id: string;
  restaurant_id: string;
  order_id: string;
  delivery_token: string;
  created_at: string;
  claimed_at: string | null;
  claimed_by: string | null;
  printed_at: string | null;
  consecutive_failures: number;
  claim_failure_recorded: boolean;
}
export const TOKEN = "a".repeat(43);
export const A = "00000000-0000-4000-8000-000000000001";
export const B = "00000000-0000-4000-8000-000000000002";
export const state = {
  jobs: [] as PrintJob[], failWrite: false, beforeClaim: null as (() => void) | null,
};
export function job(id: string, restaurant = "r1"): PrintJob {
  return { id, restaurant_id: restaurant, order_id: `order-${id}`, delivery_token: id,
    created_at: "2026-10-21T00:00:00Z", claimed_at: null, claimed_by: null, printed_at: null,
    consecutive_failures: 0, claim_failure_recorded: false };
}

interface Result { data: Record<string, unknown> | null; error: { message: string } | null }
class Query implements PromiseLike<Result> {
  private filters: ((row: Record<string, unknown>) => boolean)[] = [];
  private values: Record<string, unknown> | null = null;
  private orderKeys: string[] = [];
  constructor(private table: string) {}
  select() { return this; }
  eq(key: string, value: unknown) { this.filters.push(row => row[key] === value); return this; }
  is(key: string, value: unknown) { return this.eq(key, value); }
  // `orders.status` filters a job by its order's status, as the inner embed does.
  neq(key: string, value: unknown) {
    this.filters.push(row => (key === "orders.status" ? row.order_status ?? "received" : row[key]) !== value); return this;
  }
  not(key: string, _operator: string, value: unknown) {
    this.filters.push(row => row[key] !== value); return this;
  }
  /** PostgREST's `a.is.null,b.lt.x`: any one of them is enough. */
  or(conditions: string) {
    const tests = conditions.split(",").map(text => /^(\w+)\.(\w+)\.(.+)$/.exec(text)!.slice(1));
    this.filters.push(row => tests.some(([key, operator, value]) => operator === "is" ? String(row[key]) === value
      : operator === "eq" ? row[key] === value : row[key] !== null && Date.parse(String(row[key])) < Date.parse(value)));
    return this;
  }
  order(key: string) { this.orderKeys.push(key); return this; }
  limit() { return this; }
  update(values: Record<string, unknown>) { this.values = values; return this; }
  async maybeSingle(): Promise<Result> { return this.execute(); }
  private execute(): Result {
    if (this.values && state.failWrite) return { data: null, error: { message: "write failed" } };
    const rows: Record<string, unknown>[] = this.table === "print_jobs" ? state.jobs
      : this.table === "restaurants" ? [{ id: "r1", print_token: TOKEN, name: "Bistro", timezone: "UTC" }]
      : state.jobs.map(row => ({ id: row.order_id, restaurant_id: row.restaurant_id,
        items: [], created_at: "2026-10-21T00:00:00Z", status: row.order_status ?? "received" }));
    const matches = rows.filter(row => this.filters.every(filter => filter(row)));
    const [row] = matches.sort((left, right) => {
      for (const key of this.orderKeys) {
        const result = String(left[key]).localeCompare(String(right[key]));
        if (result) return result;
      }
      return 0;
    });
    if (row && this.values) Object.assign(row, this.values);
    return { data: row ? { ...row } : null, error: null };
  }
  then<TResult1 = Result, TResult2 = never>(
    resolve?: ((value: Result) => TResult1 | PromiseLike<TResult1>) | null,
    reject?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): PromiseLike<TResult1 | TResult2> { return Promise.resolve(this.execute()).then(resolve, reject); }
}
export const database = {
  from: (table: string) => new Query(table),
  async rpc(name: string, args: { p_restaurant: string; p_order?: string; p_delivery?: string; p_device?: string | null }) {
    if (state.failWrite) return { data: null, error: { message: "write failed" } };
    if (name === "claim_kitchen_print_v2" && state.beforeClaim) {
      const race = state.beforeClaim; state.beforeClaim = null; race();
    }
    const jobs = state.jobs.filter(row => row.restaurant_id === args.p_restaurant);
    const printable = (row: PrintJob) => !["cancelled", "pending_payment"].includes(String(row.order_status));
    const device = args.p_device ?? null;
    if (name === "claim_kitchen_print_v2") {
      const free = (row: PrintJob) => row.claimed_at === null || row.claimed_by === null || row.claimed_by === device
        || row.claim_failure_recorded || Date.parse(row.claimed_at) < Date.now() - 120_000;
      const found = jobs.find(row => row.delivery_token === args.p_delivery && row.printed_at === null && printable(row) && free(row));
      if (found) Object.assign(found, { claimed_at: new Date().toISOString(), claimed_by: device, claim_failure_recorded: false });
      return { data: Boolean(found), error: null };
    }
    if (name === "record_print_failure_v2") {
      const found = jobs.find(row => row.delivery_token === args.p_delivery &&
        row.printed_at === null && row.claimed_at !== null && !row.claim_failure_recorded
        && (row.claimed_by === null || row.claimed_by === device));
      if (found) {
        found.consecutive_failures++;
        found.claim_failure_recorded = true;
        if (found.consecutive_failures % 3 === 0) found.created_at = new Date().toISOString();
      }
      return { data: null, error: null };
    }
    if (name !== "rearm_kitchen_print_v2") return { data: null, error: { message: "unknown RPC" } };
    const found = jobs.find(row => row.order_id === args.p_order);
    if (!found || !printable(found)) return { data: false, error: null };
    Object.assign(found, { delivery_token: randomUUID(), created_at: new Date().toISOString(),
      claimed_at: null, printed_at: null, consecutive_failures: 0, claim_failure_recorded: false });
    return { data: true, error: null };
  },
};
