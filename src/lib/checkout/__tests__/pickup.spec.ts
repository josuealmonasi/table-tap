import { describe, expect, it } from "vitest";
import { PICKUP_SCOPE, pickupContact, samePickupContact } from "@/lib/checkout/pickup";

describe("who collects a pickup", () => {
  it("keeps a name to call, and a normalized email and phone when they are given", () => {
    expect(pickupContact({ name: "  Ana \n López ", email: " Ana@Example.COM ", phone: "+52 (55) 1234-5678" }))
      .toEqual({ name: "Ana López", email: "ana@example.com", phone: "+525512345678" });
    expect(pickupContact({ name: "Ana" })).toEqual({ name: "Ana", email: null, phone: null });
    expect(pickupContact({ name: "Ana", email: "", phone: null })).toEqual({ name: "Ana", email: null, phone: null });
  });

  it("refuses no name, and an email or phone that would never reach anybody", () => {
    for (const raw of [null, "Ana", {}, { name: "   " }, { name: 7 }, { name: "Ana", email: "ana@site" },
      { name: "Ana", email: 5 }, { name: "Ana", phone: "123" }, { name: "Ana", phone: "55-12ab-34" },
      { name: "Ana", phone: "+1234567890123456" }]) {
      expect(pickupContact(raw), JSON.stringify(raw)).toBeNull();
    }
  });

  it("names a retry by mode and timing only, and compares who collects it field by field", () => {
    const ana = pickupContact({ name: "Ana", email: "ana@example.com", phone: "5512345678" })!;
    expect(PICKUP_SCOPE).toBe("pickup:asap");
    expect(samePickupContact(ana, { ...ana })).toBe(true);
    expect(samePickupContact(ana, { ...ana, name: "Beto" })).toBe(false);
    expect(samePickupContact(ana, { ...ana, email: null })).toBe(false);
    expect(samePickupContact(ana, { ...ana, phone: "5512345679" })).toBe(false);
  });
});
