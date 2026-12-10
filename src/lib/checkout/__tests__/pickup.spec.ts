import { describe, expect, it } from "vitest";
import { pickupContact, pickupScope } from "@/lib/checkout/pickup";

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

  it("names the same pickup the same way and any other detail differently", () => {
    const ana = pickupContact({ name: "Ana", email: "ana@example.com" })!;
    expect(pickupScope(ana)).toBe(pickupScope({ ...ana }));
    expect(pickupScope(ana)).not.toBe(pickupScope({ ...ana, name: "Beto" }));
    expect(pickupScope(ana)).not.toBe(pickupScope({ ...ana, email: null }));
    expect(pickupScope(ana)).not.toBe(pickupScope({ ...ana, phone: "5512345678" }));
    expect(pickupScope(ana)).toMatch(/^pickup:[0-9a-f]{64}$/);
  });
});
