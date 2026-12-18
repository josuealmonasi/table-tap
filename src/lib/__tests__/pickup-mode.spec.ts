import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { pickupDetails, pickupEta, returnsToPickup, type PickupOffer } from "@/lib/pickup-mode";

/**
 * Order ahead on the customer's side: pickup is chosen, never assumed, and
 * comes back after Stripe's cancel page only when the restaurant still takes it.
 */
const open: PickupOffer = { prepMinutes: 20, hours: { enabled: true, rules: [{ days: [1], allDay: true }] } };

describe("pickup mode", () => {
  it("returns to pickup from Stripe's cancel page only while pickup is open", () => {
    expect(returnsToPickup("?cancelled=1&pickup=1", open)).toBe(true);
    // Closed since the diner left: the menu does not reopen a pickup it would refuse.
    expect(returnsToPickup("?cancelled=1&pickup=1", null)).toBe(false);
  });

  it("reads the same parameter Stripe's cancel URL writes for a pickup", () => {
    const session = readFileSync("src/lib/checkout/card-session.ts", "utf8");
    expect(session).toContain('?cancelled=1${p.pickup ? "&pickup=1" : ""}');
  });

  it("never chooses pickup without the diner having chosen it", () => {
    expect(returnsToPickup("", open)).toBe(false);
    expect(returnsToPickup("?cancelled=1", open)).toBe(false);
    expect(returnsToPickup("?pickup=0", open)).toBe(false);
    expect(returnsToPickup("?pickup=true", open)).toBe(false);
  });

  it("sends the name trimmed and leaves out contact nobody typed", () => {
    expect(pickupDetails("  Ana  ", "", "   ")).toEqual({ name: "Ana" });
    expect(pickupDetails("Ana", " ana@example.com ", " 55 1234 5678 "))
      .toEqual({ name: "Ana", email: "ana@example.com", phone: "55 1234 5678" });
  });

  it("quotes the ready time as now plus the preparation, on the restaurant's clock", () => {
    const now = new Date("2026-12-18T18:00:00Z");
    expect(pickupEta(now, 20, "America/Mexico_City", "en-US")).toMatch(/12:20/);
    expect(pickupEta(now, 45, "UTC", "es-MX")).toMatch(/0?6:45/);
    // A time zone the browser does not know still gives a time.
    expect(pickupEta(now, 20, "Not/AZone", "en-US")).toMatch(/\d/);
  });
});
