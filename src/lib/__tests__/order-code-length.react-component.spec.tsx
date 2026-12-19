import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi, beforeEach } from "vitest";
import {
  ORDER_CODE_LENGTH, ambiguousCodes, idMatchesCode, orderCode, orderCodeHex, orderCodeRange, paymentCode, paymentCodeRange,
} from "@/lib/order-code";
import { orderCode as reexported, type Order } from "@/lib/types";
import { matchesBill, openBills } from "@/lib/open-bills";
import { kitchenTicket } from "@/lib/ticket";
import { en } from "@/lib/i18n/en";
import { es } from "@/lib/i18n/es";

vi.mock("@/lib/i18n/context", () => ({ useT: () => (key: string, vars?: Record<string, unknown>) => (vars?.n ? `${key}:${String(vars.n)}` : key) }));
const { default: AmbiguousCodeNotice } = await import("@/components/dashboard/AmbiguousCodeNotice.react-component");
beforeEach(() => { vi.stubGlobal("React", React); });

/**
 * Codes went from four hex characters to six on 2026-12-02. A production audit
 * found three pairs of orders sharing a four-character code among 545. Tickets
 * already printed with four still have to find their order.
 */

// Two orders whose ids share their first four hex characters, and differ at five.
const A = "f4cf5a00-1111-4111-8111-111111111111";
const B = "f4cf9100-2222-4222-8222-222222222222";
const OTHER = "0badc0de-3333-4333-8333-333333333333";

function order(id: string, over: Partial<Order> = {}): Order {
  return {
    id, restaurant_id: "r1", table_id: null, table_label: null, status: "received", total: 100, currency: "MXN",
    items: [{ itemId: "i", name: "Taco", qty: 1, price: 100 }], created_at: "2026-12-02T12:00:00Z", paid: false,
    ...over,
  } as Order;
}

describe("the code on the ticket", () => {
  it("shows six hex characters, uppercase", () => {
    expect(ORDER_CODE_LENGTH).toBe(6);
    expect(orderCode(A)).toBe("ORD-F4CF5A");
    expect(orderCode(A.toUpperCase())).toBe("ORD-F4CF5A");
    expect(orderCode(A)).toMatch(/^ORD-[0-9A-F]{6}$/);
  });

  it("is the same function wherever it is imported from", () => {
    // types.ts re-exports it for its many readers; there is no second copy.
    expect(reexported).toBe(orderCode);
  });

  it("tells apart two orders a four-character code could not", () => {
    expect(orderCode(A)).not.toBe(orderCode(B));
    expect(orderCode(A).slice(0, 8)).toBe(orderCode(B).slice(0, 8));
  });

  it("keeps the PAY- code of #778 at eight characters", () => {
    expect(paymentCode("1a2b3c4d-0000-4000-8000-000000000000")).toBe("PAY-1A2B3C4D");
    expect(paymentCodeRange(paymentCode("1a2b3c4d-0000-4000-8000-000000000000"))).toEqual({
      from: "1a2b3c4d-0000-0000-0000-000000000000", to: "1a2b3c4d-ffff-ffff-ffff-ffffffffffff",
    });
    // A PAY- code is never read as an order code, and back.
    expect(orderCodeRange("PAY-1A2B3C4D")).toBeNull();
    expect(paymentCodeRange(orderCode(A))).toBeNull();
  });
});

describe("searching with 4, 5 or 6 characters", () => {
  it("accepts every length, with or without ORD-, in any case", () => {
    for (const q of ["ORD-F4CF", "ord-f4cf", "F4CF", "f4cf", "ORD F4CF", "ORD-F4CF5", "f4cf5", "ORD-F4CF5A", "ord-f4cf5a", "F4CF5A", " Ord-F4cf5A "]) {
      expect(orderCodeRange(q), q).not.toBeNull();
      expect(idMatchesCode(A, q), q).toBe(true);
    }
  });

  it("narrows as the code gets longer: four covers both, six covers one", () => {
    const four = orderCodeRange("ORD-F4CF")!;
    const five = orderCodeRange("ORD-F4CF5")!;
    const six = orderCodeRange("ORD-F4CF5A")!;
    expect(four.from <= five.from && five.to <= four.to).toBe(true);
    expect(five.from <= six.from && six.to <= five.to).toBe(true);
    const inside = (id: string, r: { from: string; to: string }) => id >= r.from && id <= r.to;
    expect([inside(A, four), inside(B, four)]).toEqual([true, true]);
    expect([inside(A, five), inside(B, five)]).toEqual([true, false]);
    expect([inside(A, six), inside(B, six)]).toEqual([true, false]);
    expect(six).toEqual({ from: "f4cf5a00-0000-0000-0000-000000000000", to: "f4cf5aff-ffff-ffff-ffff-ffffffffffff" });
  });

  it("still reads a short bare number as a table", () => {
    expect(orderCodeHex("6")).toBeNull();
    expect(orderCodeHex("f4c")).toBeNull();
    expect(orderCodeHex("ORD-F4")).toBe("f4");
  });

  it("matches Cuentas bills by prefix, for both lengths", () => {
    const bills = openBills([order(A), order(B), order(OTHER)]);
    const hits = (q: string) => bills.filter(b => matchesBill(b, q)).map(b => b.orderIds[0]);
    expect(hits("ORD-F4CF")).toEqual([A, B]);
    expect(hits("ORD-F4CF5A")).toEqual([A]);
    expect(hits("f4cf91")).toEqual([B]);
    // The middle of a code is not the code.
    expect(hits("CF5A")).toEqual([]);
  });
});

describe("a code that names more than one order", () => {
  it("lists every order an old four-character code matches", () => {
    expect(ambiguousCodes("ORD-F4CF", [A, B, OTHER])).toEqual(["ORD-F4CF5A", "ORD-F4CF91"]);
  });

  it("lists nothing when the code names one order, or is not a code", () => {
    expect(ambiguousCodes("ORD-F4CF5A", [A, B, OTHER])).toEqual([]);
    expect(ambiguousCodes("ORD-F4CF", [A, OTHER])).toEqual([]);
    expect(ambiguousCodes("Patio", [A, B])).toEqual([]);
    expect(ambiguousCodes("PAY-F4CF5A00", [A, B])).toEqual([]);
  });

  it("shows the choices with their full codes, and renders nothing for one", () => {
    const choices = [
      { key: A, code: orderCode(A), where: "Mesa 3" },
      { key: B, code: orderCode(B), where: null },
    ];
    const html = renderToStaticMarkup(<AmbiguousCodeNotice choices={choices} onPick={() => undefined} />);
    expect(html).toContain("orders.codeAmbiguous:2");
    expect(html).toContain("ORD-F4CF5A");
    expect(html).toContain("ORD-F4CF91");
    expect(html).toContain("Mesa 3");
    expect(html.match(/<button/g)).toHaveLength(2);
    expect(renderToStaticMarkup(<AmbiguousCodeNotice choices={choices.slice(0, 1)} onPick={() => undefined} />)).toBe("");
  });

  it("is said in both languages", () => {
    expect(en.orders.codeAmbiguous).toContain("{n}");
    expect(es.orders.codeAmbiguous).toContain("{n}");
  });
});

describe("a six-character code fits a thermal ticket's header", () => {
  // 58mm rolls print 32 characters a line; 80mm print 48.
  const NARROWEST = 32;
  const widest = "ORD-FFFFFF";

  it("keeps the kitchen ticket's code line on one line", () => {
    const text = kitchenTicket({ id: "ffffffff-0000-4000-8000-000000000000", items: [], created_at: "2026-12-02T12:00:00Z" },
      { name: "El Fogón", timeZone: "America/Mexico_City" }, key => key);
    const line = text.split("\n").find(l => l.includes(widest));
    expect(line?.trim()).toBe(widest);
    expect(line!.length).toBeLessThanOrEqual(48);
  });

  it("keeps the receipt heading and the folio row within 32 columns, in both languages", () => {
    for (const messages of [en, es]) {
      for (const code of [widest, "PAY-FFFFFFFF"]) {
        expect(messages.receipt.heading.replace("{code}", code).length).toBeLessThanOrEqual(NARROWEST);
        expect(`${messages.saleTicket.folio} ${code}`.length).toBeLessThanOrEqual(NARROWEST);
        expect(`${messages.dash.tableN.replace("{label}", "Patio 10")} · ${code}`.length).toBeLessThanOrEqual(NARROWEST);
      }
    }
  });
});
