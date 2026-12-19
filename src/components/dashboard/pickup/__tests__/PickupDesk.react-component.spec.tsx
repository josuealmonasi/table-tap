// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import type { DeskPickup } from "@/lib/pickup-desk";

const { pickups } = vi.hoisted(() => ({ pickups: [] as DeskPickup[] }));
vi.mock("@/hooks/usePickupDesk", () => ({
  usePickupDesk: () => ({ pickups, failed: false, refresh: vi.fn(), drop: vi.fn() }),
}));
const { default: PickupDesk } = await import("../PickupDesk.react-component");

const pickup = (over: Partial<DeskPickup>): DeskPickup => ({
  orderId: "o1", ref: "ACD34", name: "Ana", status: "ready", dishes: 1, noticeUncertain: false,
  promisedAt: "2026-12-10T13:00:00Z", readyAt: "2026-12-10T12:50:00Z", ...over,
});

describe("pickup desk", () => {
  it("says when nobody knows whether the ready email arrived, and only then", async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubGlobal("React", React);
    pickups.splice(0, pickups.length, pickup({ noticeUncertain: true }), pickup({ orderId: "o2", ref: "HJK79" }));
    const host = document.createElement("div");
    const root = createRoot(host);
    await act(async () => root.render(<PickupDesk restaurantId="r1" timeZone="America/Mexico_City" />));
    // Without a provider t() answers the key: one row carries the line.
    const rows = [...host.querySelectorAll("li")];
    expect(rows.map(row => row.textContent?.includes("pickupDesk.noticeUncertain"))).toEqual([true, false]);
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  });
});
