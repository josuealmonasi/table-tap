import { describe, expect, it } from "vitest";
import { deskOrder, noShowDueAt, type DeskPickup } from "@/lib/pickup-desk";
import { HANDOFF_REFUSAL, noShowRefusal, normalRef } from "@/lib/pickup-handoff";
import { outcomeKey } from "@/hooks/usePickupOutcomes";
import { isCounterOrder } from "@/hooks/useCounterPickup";

const pickup = (over: Partial<DeskPickup>): DeskPickup => ({
  orderId: "o1", ref: "ACD34", name: "Ana", status: "ready", dishes: 1, noticeUncertain: false,
  promisedAt: "2026-12-10T13:00:00Z", readyAt: "2026-12-10T12:50:00Z", ...over,
});

describe("the pickup desk", () => {
  it("offers a no-show 30 minutes after the later of the promise and readiness", () => {
    expect(noShowDueAt(pickup({}))?.toISOString()).toBe("2026-12-10T13:30:00.000Z");
    expect(noShowDueAt(pickup({ readyAt: "2026-12-10T13:20:00Z" }))?.toISOString()).toBe("2026-12-10T13:50:00.000Z");
    // Never while the kitchen is still making it.
    expect(noShowDueAt(pickup({ status: "confirmed", readyAt: null }))).toBeNull();
  });

  it("lists ready pickups first, then by the time promised", () => {
    const list = [
      pickup({ orderId: "late", status: "confirmed", readyAt: null, promisedAt: "2026-12-10T14:00:00Z" }),
      pickup({ orderId: "soon", status: "confirmed", readyAt: null, promisedAt: "2026-12-10T13:10:00Z" }),
      pickup({ orderId: "ready" }),
    ].sort(deskOrder);
    expect(list.map(p => p.orderId)).toEqual(["ready", "soon", "late"]);
  });

  it("reads a reference as typed or read out, and nothing else", () => {
    expect(normalRef(" acd34 ")).toBe("ACD34");
    // The alphabet leaves out look-alikes such as O and 0.
    expect(normalRef("ACDO4")).toBeNull();
    expect(normalRef("ACD3")).toBeNull();
    expect(normalRef(42)).toBeNull();
  });

  it("explains every refusal with its own message", () => {
    expect(HANDOFF_REFUSAL.missing).toEqual(["apiErr.pickupNotFound", 404]);
    expect(HANDOFF_REFUSAL.forbidden[1]).toBe(403);
    expect(noShowRefusal("early")).toEqual(["apiErr.pickupNoShowEarly", 409]);
    expect(noShowRefusal("refund_capacity")).toEqual(["apiErr.pickupNoShowRefund", 409]);
    expect(noShowRefusal("something_new")[1]).toBe(503);
  });

  it("says in history how a pickup ended", () => {
    const base = { orderId: "o1", ref: "ACD34", decision: null, refundPending: false } as const;
    expect(outcomeKey({ ...base, status: "picked_up" })).toBe("orders.pickupHandedOver");
    expect(outcomeKey({ ...base, status: "no_show", decision: "keep" })).toBe("orders.pickupNoShowKeep");
    expect(outcomeKey({ ...base, status: "no_show", decision: "refund", refundPending: true })).toBe("orders.pickupNoShowRefundPending");
    expect(outcomeKey({ ...base, status: "no_show", decision: "refund" })).toBe("orders.pickupNoShowRefund");
    expect(outcomeKey({ ...base, status: "ready" })).toBeNull();
    expect(outcomeKey(undefined)).toBeNull();
  });

  it("keeps pickups off the till's walk-in strip", () => {
    expect(isCounterOrder({ table_id: null, status: "ready", fulfilment: "standard" })).toBe(true);
    expect(isCounterOrder({ table_id: null, status: "ready", fulfilment: "pickup" })).toBe(false);
    expect(isCounterOrder({ table_id: "t1", status: "ready", fulfilment: "standard" })).toBe(false);
  });
});
