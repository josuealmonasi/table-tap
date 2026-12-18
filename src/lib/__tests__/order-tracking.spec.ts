import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  order: {} as Record<string, unknown>,
  progress: {} as Record<string, unknown>,
  restaurant: { timezone: "America/Tijuana" } as Record<string, unknown>,
  selected: [] as Array<{ table: string; columns: string }>,
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (table: string) => {
      const query = {
        select: (columns: string) => { state.selected.push({ table, columns }); return query; },
        eq: () => query,
        maybeSingle: async () => {
          const columns = state.selected.filter(row => row.table === table).at(-1)?.columns.split(",").map(column => column.trim()) ?? [];
          const source = table === "orders" ? state.order : table === "order_pickups" ? state.progress : state.restaurant;
          const data = Object.fromEntries(Object.entries(source).filter(([key]) => columns.includes(key)));
          return { data, error: null };
        },
      };
      return query;
    },
  }),
}));
vi.mock("@/lib/return-components", () => ({
  readReturnAdjustments: async () => [], returnComponents: vi.fn(), verifyReturnedOrder: vi.fn(),
}));
vi.mock("@/lib/receipt-return-source", () => ({ readReceiptReturns: vi.fn() }));
vi.mock("@/lib/rate-limit", () => ({
  clientKey: () => "test-client", forTheRoom: (limit: number) => limit, isRateLimited: async () => false,
}));

import { fetchTrackedOrder } from "@/lib/order-tracking";
import { GET } from "@/app/api/order-status/route";
import { NextRequest } from "next/server";
import { en } from "@/lib/i18n/en";
import { es } from "@/lib/i18n/es";

const id = "123e4567-e89b-12d3-a456-426614174000";

function setOrder(status: string, pickupStatus: string, decision: string | null = null): void {
  state.order = {
    id, restaurant_id: "restaurant", table_id: null, table_label: null, status, fulfilment: "pickup",
    items: [], total: 10, tip: 0, service_fee: 0, currency: "MXN", paid: true, written_off: false,
    customer_name: "Private Name", email: "private@example.com", phone: "+5215555555555",
  };
  state.progress = {
    status: pickupStatus, handoff_ref: "AB234", promised_at: "2026-12-11T18:30:00.000Z",
    no_show_decision: decision, email: "private@example.com", phone: "+5215555555555", name: "Private Name",
  };
}

describe("customer pickup tracker projection", () => {
  beforeEach(() => { state.selected = []; });

  it.each([
    ["confirmed", "received", "confirmed", null],
    ["preparing", "preparing", "confirmed", null],
    ["ready", "ready", "ready", null],
    ["picked up", "completed", "picked_up", null],
    ["cancelled", "cancelled", "cancelled", null],
    ["refunded", "completed", "no_show", "refund"],
  ])("projects %s with its handoff reference and promised time", async (_label, orderStatus, progressStatus, decision) => {
    setOrder(orderStatus, progressStatus, decision);
    const tracked = await fetchTrackedOrder(id);
    expect(tracked?.pickup).toEqual({
      status: progressStatus === "no_show" ? "refunded" : progressStatus === "cancelled" ? "cancelled"
        : progressStatus === "picked_up" ? "picked_up" : progressStatus === "ready" ? "ready"
          : orderStatus === "preparing" ? "preparing" : "confirmed",
      handoff_ref: "AB234",
      promised_at: "2026-12-11T18:30:00.000Z",
      time_zone: "America/Tijuana",
    });
  });

  it("keeps contact details out of both page and polling projections", async () => {
    setOrder("received", "confirmed");
    const pageProjection = await fetchTrackedOrder(id);
    const response = await GET(new NextRequest(`https://tabletap.test/api/order-status?id=${id}`));
    const pollProjection = await response.json();

    expect(pollProjection).toEqual(pageProjection);
    const serialized = JSON.stringify(pollProjection);
    for (const privateValue of ["Private Name", "private@example.com", "+5215555555555", "customer_name"]) {
      expect(serialized).not.toContain(privateValue);
    }
    expect(state.selected).toEqual([
      expect.objectContaining({ table: "orders", columns: expect.not.stringContaining("customer_name") }),
      expect.objectContaining({ table: "order_pickups", columns: "status, handoff_ref, promised_at, no_show_decision" }),
      expect.objectContaining({ table: "restaurants", columns: "timezone" }),
      expect.objectContaining({ table: "orders", columns: expect.not.stringContaining("customer_name") }),
      expect.objectContaining({ table: "order_pickups", columns: "status, handoff_ref, promised_at, no_show_decision" }),
      expect.objectContaining({ table: "restaurants", columns: "timezone" }),
    ]);
    expect(state.selected.some(query => query.table === "order_pickup_private")).toBe(false);
  });

  it("has tracker copy for every pickup state in English and Spanish", () => {
    for (const key of ["pickupAwaiting_payment", "pickupConfirmed", "pickupPreparing", "pickupReady", "pickupPicked_up", "pickupCancelled", "refunded"] as const) {
      expect(en.tracker[key]).toBeTruthy();
      expect(es.tracker[key]).toBeTruthy();
    }
    expect(en.tracker.pickupReference).toBeTruthy();
    expect(es.tracker.pickupReference).toBeTruthy();
    expect(en.tracker.pickupPromised).toBeTruthy();
    expect(es.tracker.pickupPromised).toBeTruthy();
  });
});
