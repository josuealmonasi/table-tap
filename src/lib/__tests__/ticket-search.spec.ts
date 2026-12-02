import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { orderCode, type Order } from "@/lib/types";
import { matchesBill, openBills, billsWithOrders } from "@/lib/open-bills";
import { orderCodeRange, paymentCode, paymentCodeRange } from "@/lib/order-code";
import { CLOSED_STATUSES, statusMeta, stillOpen } from "@/lib/order-status";
import { billsReturnPath, safeLoginNext } from "@/lib/login-next";
import { ordersForPaymentCode } from "@/lib/payment-code-orders";
import { en } from "@/lib/i18n/en";
import { es } from "@/lib/i18n/es";

/**
 * "I can't find a ticket" (owner report 2026-12-01): six ways a code printed
 * on a ticket led nowhere. One test per gap.
 */

const order = (over: Partial<Order> = {}): Order =>
  ({
    id: "11111111-1111-4111-8111-111111111111", restaurant_id: "r", table_id: null, table_label: null,
    customer_name: null, items: [], total: 50, discount: 0, coupon_code: null, paid: false,
    written_off: false, status: "received", created_at: "2026-12-01T10:00:00.000Z", session_id: null,
    ...over,
  }) as unknown as Order;

describe("1. an open table's bill is found by any of its orders' codes", () => {
  const table = openBills([
    order({ id: "1960abcd-1111-4111-8111-111111111111", table_id: "t1", table_label: "Patio 3" }),
    order({ id: "77aa0000-2222-4222-8222-222222222222", table_id: "t1", table_label: "Patio 3" }),
  ]);

  it("keeps every order's code on the bill, while the row still shows the table", () => {
    expect(table).toHaveLength(1);
    expect(table[0].code).toBeNull();
    expect(table[0].codes).toEqual(["ORD-1960AB", "ORD-77AA00"]);
  });

  it("matches the first and the second order's code, however it is typed", () => {
    for (const q of ["ORD-1960", "ord1960", "ord 1960", "1960", "ORD-77AA", "77aa"]) {
      expect(matchesBill(table[0], q), q).toBe(true);
    }
    expect(matchesBill(table[0], "ORD-1961")).toBe(false);
  });
});

describe("2. history searches every status for a code, and says which are still open", () => {
  it("covers all statuses only when the query is a code", async () => {
    vi.doMock("@/lib/supabase/client", () => ({ createClient: () => ({}) }));
    const { historyStatuses } = await import("@/hooks/useOrderHistory");
    expect(historyStatuses("ORD-1960")).toBeNull();
    expect(historyStatuses("PAY-1A2B3C4D")).toBeNull();
    expect(historyStatuses("Patio 3")).toEqual(CLOSED_STATUSES);
    expect(historyStatuses("")).toEqual(CLOSED_STATUSES);
  });

  it("labels open and card-pending orders, never closed ones", () => {
    expect(stillOpen("pending_payment")).toBe(true);
    expect(stillOpen("preparing")).toBe(true);
    expect(stillOpen("completed")).toBe(false);
    expect(stillOpen("cancelled")).toBe(false);
    expect(en.orders.historyStillOpen).toBeTruthy();
    expect(es.orders.historyStillOpen).toBeTruthy();
    expect(statusMeta("pending_payment").labelKey).toBe("orders.statusAwaitingPayment");
    expect(en.orders.statusAwaitingPayment).toMatch(/card/i);
    expect(es.orders.statusAwaitingPayment).toMatch(/tarjeta/i);
  });
});

describe("3. a PAY- receipt code resolves through payments to its orders", () => {
  it("reads the code a receipt prints, and only with its label", () => {
    const id = "1a2b3c4d-0000-4000-8000-000000000000";
    const printed = `PAY-${id.slice(0, 8).toUpperCase()}`;
    const range = paymentCodeRange(printed)!;
    expect(range.from <= id && id <= range.to).toBe(true);
    expect(paymentCodeRange("pay 1a2b")).not.toBeNull();
    // Bare hex is an ORDER code; a payment code without its label is not guessed.
    expect(paymentCodeRange("1a2b3c4d")).toBeNull();
    expect(paymentCodeRange("PAY-1a")).toBeNull();
    expect(paymentCodeRange("PAY-zzzz")).toBeNull();
    expect(orderCodeRange(printed)).toBeNull();
  });

  it("the receipt still prints that shape", () => {
    expect(readFileSync("src/lib/receipt.ts", "utf8")).toContain("paymentCode(payment.id)");
    expect(paymentCode("1a2b3c4d-0000-4000-8000-000000000000")).toBe("PAY-1A2B3C4D");
  });

  it("follows order_id, allocations and the sitting, every read scoped to the restaurant", async () => {
    const scopes: string[] = [];
    const rows: Record<string, unknown[]> = {
      payments: [{ id: "1a2b3c4d-0000-4000-8000-000000000000", order_id: "o-direct", session_id: "s1" }],
      payment_allocations: [{ order_id: "o-allocated" }],
      orders: [{ id: "o-direct" }, { id: "o-allocated" }, { id: "o-sitting" }],
    };
    const db = { from: (table: string) => {
      const q = {
        select: () => q, gte: () => q, lte: () => q, order: () => q, limit: () => q, in: () => q,
        eq: (col: string, value: string) => { if (col === "restaurant_id") scopes.push(`${table}:${value}`); return q; },
        then: (done: (r: { data: unknown[]; error: null }) => void) => done({ data: rows[table], error: null }),
      };
      return q;
    } };
    const ids = await ordersForPaymentCode(db as never, "mine", paymentCodeRange("PAY-1A2B3C4D")!);
    expect(ids.sort()).toEqual(["o-allocated", "o-direct", "o-sitting"]);
    expect(scopes.length).toBeGreaterThanOrEqual(4);
    expect(scopes.every(s => s.endsWith(":mine"))).toBe(true);
  });

  it("filters the open bills by the orders a payment paid for", () => {
    const bills = openBills([
      order({ id: "a1111111-1111-4111-8111-111111111111", table_id: "t1" }),
      order({ id: "b2222222-2222-4222-8222-222222222222" }),
    ]);
    expect(billsWithOrders(bills, ["a1111111-1111-4111-8111-111111111111"]).map(b => b.tableId)).toEqual(["t1"]);
    expect(billsWithOrders(bills, [])).toEqual([]);
  });
});

describe("4. a ticket's QR survives sign-in", () => {
  const id = "1960abcd-1234-4567-89ab-cdef01234567";

  it("allows exactly /dashboard/bills?order=<uuid>", () => {
    expect(safeLoginNext(`/dashboard/bills?order=${id}`)).toBe(`/dashboard/bills?order=${id}`);
    expect(billsReturnPath(id)).toBe(`/dashboard/bills?order=${id}`);
    expect(billsReturnPath(id.toUpperCase())).toBe(`/dashboard/bills?order=${id}`);
  });

  it("refuses everything else, so it is never an open redirect", () => {
    for (const bad of [
      "//evil.example/dashboard/bills?order=" + id, "https://evil.example/", "/dashboard/bills",
      `/dashboard/bills?order=${id}&next=//evil.example`, `/dashboard/bills?order=${id}#x`,
      `/dashboard/bills?order=not-an-id`, `/dashboard/bills/../../x?order=${id}`,
      `/dashboard/billsX?order=${id}`, ` /dashboard/bills?order=${id}`, `/dashboard/bills?order=${id}\n`,
    ]) expect(safeLoginNext(bad), bad).toBeNull();
    expect(billsReturnPath(["a", "b"])).toBeNull();
    expect(billsReturnPath(undefined)).toBeNull();
    expect(billsReturnPath(`${id}&x=1`)).toBeNull();
  });

  describe("the guard", () => {
    const state = { user: null as null | { id: string }, to: "" };
    beforeEach(() => { state.to = ""; vi.resetModules(); });
    async function guard(next: string | null) {
      vi.doMock("@/lib/membership", () => ({
        getMember: async () => ({ user: state.user, membership: null }),
        MANAGES: () => true, SETTLES: () => true,
      }));
      vi.doMock("next/navigation", () => ({ redirect: (to: string) => { state.to = to; throw new Error("redirected"); } }));
      const { requireSettles } = await import("@/lib/page-guard");
      await expect(requireSettles(next)).rejects.toThrow("redirected");
      return state.to;
    }

    it("sends a signed-out scan to sign-in with the order to come back to", async () => {
      state.user = null;
      expect(await guard(`/dashboard/bills?order=${id}`))
        .toBe(`/login?next=${encodeURIComponent(`/dashboard/bills?order=${id}`)}`);
      expect(await guard("https://evil.example/")).toBe("/login");
    });

    it("never loops someone signed in without a restaurant", async () => {
      state.user = { id: "u" };
      expect(await guard(`/dashboard/bills?order=${id}`)).toBe("/login");
    });
  });
});

describe("5. a scan says why it found no open bill", () => {
  it("names the restaurant and both likely causes, in both languages", () => {
    expect(es.scan.notHere).toContain("{restaurant}");
    expect(es.scan.notHere).toMatch(/otra sucursal/);
    expect(es.scan.notHere).toMatch(/ya no existe/);
    expect(en.scan.notHere).toContain("{restaurant}");
    expect(en.scan.closed).toBeTruthy();
    expect(es.scan.closed).toBeTruthy();
    expect(en.dash.billsPaymentClosed && es.dash.billsPaymentClosed).toBeTruthy();
    expect(en.dash.billsPaymentNone && es.dash.billsPaymentNone).toBeTruthy();
  });
});

describe("6. the seed records each payment's tip", () => {
  it("writes tip on both payment inserts, so money-check can split principal and tip", () => {
    const seed = readFileSync("scripts/mock-data.mjs", "utf8");
    expect(seed).toMatch(/\["restaurant_id", "order_id", "session_id", "amount", "tip", "method"/);
    expect(seed).toMatch(/insert into payments \(restaurant_id, order_id, session_id, amount, tip, method/);
    expect(seed).toMatch(/select id, restaurant_id, session_id, total, tip, pay_method/);
  });
});

it("the order code on a bill is the one the ticket prints", () => {
  const id = "1960abcd-1111-4111-8111-111111111111";
  expect(openBills([order({ id, table_id: "t" })])[0].codes[0]).toBe(orderCode(id));
});
