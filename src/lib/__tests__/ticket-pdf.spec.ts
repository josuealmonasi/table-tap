import { writeFileSync } from "node:fs";
import PDFDocument from "pdfkit";
import { afterEach, expect, it, vi } from "vitest";
import { planColumns, ticketPdf, wrapToWidth } from "@/lib/ticket-pdf";
import { printable } from "@/lib/ticket-fonts";
import { TICKET_FONTS } from "@/lib/ticket-font-ids";
import { receiptModel, type ReceiptModel, type ReceiptOrder } from "@/lib/receipt";
import { messagesFor, translate } from "@/lib/i18n";
import { ticketText } from "@/lib/ticket-place";

const model: ReceiptModel = {
  code: "ORD-5C9D", sessionCode: "SES-AB12CD", saleType: "Comer aquí · Mesa 4",
  orderedAt: "11 nov 2026, 15:25", printedAt: "11 nov 2026, 16:25", cur: "MXN", payMethod: "cash",
  lines: [
    { label: "2× Tonkotsu Ramen", qty: 2, name: "Tonkotsu Ramen", unit: 195, amount: 390 },
    { label: "1× Chocolate Lava Cake con helado de vainilla", qty: 1, name: "Chocolate Lava Cake con helado de vainilla", unit: 105, amount: 105 },
    { label: "3× Green Tea", qty: 3, name: "Green Tea", unit: 45, amount: 135 },
  ],
  rows: [["Propina", "MX$63.00"]], totalLabel: "Total", paid: 693, vatParts: [{ rate: 16, base: 630 }],
};
const text = ticketText((key, vars) => translate(messagesFor("es"), key, vars));

const place = {
  name: "Demo Bistro", legalName: "Demo Bistro S.A. de C.V.", rfc: "DBI010101AB1",
  regime: "601 General de Ley Personas Morales",
  addressLines: ["Av. Los Pinos 245, Int. 3", "Col. Centro, C.P. 44100", "Guadalajara, Jalisco"], phone: "(33) 2456 7890",
};
const card = { last4: "K7P2", progress: 5, goal: 8, message: "Te faltan 3 para Postre gratis" };
/** 4 points a character: enough to test the arithmetic without a font. */
const measure = (s: string) => s.length * 4;

it("wraps by the font's own measure and cuts a word longer than the line", () => {
  expect(wrapToWidth("Chocolate Lava Cake con helado", 60, measure)).toEqual(["Chocolate Lava", "Cake con helado"]);
  expect(wrapToWidth("Supercalifragilistico", 40, measure)).toEqual(["Supercalif", "ragilistic", "o"]);
});

it("sizes the columns to what this ticket prints, and gives big amounts their own row (Codex review)", () => {
  const normal = planColumns(model, text.header, measure);
  expect(normal.ownLine).toBe(false);
  expect(normal.amount).toBe(measure("MX$390.00"));
  const big: ReceiptModel = { ...model, lines: [{ label: "", qty: 2, name: "Barra libre para evento privado", unit: 10000, amount: 20000 }] };
  const wide = planColumns(big, text.header, s => s.length * 6);
  expect(wide.ownLine).toBe(true);
  expect(wide.qty + wide.name).toBeLessThanOrEqual(226.77 - 24);
});

it("prints what each face can draw", () => {
  expect(printable("Piña colada 🍍 jalapeño −MX$5.00")).toBe("Piña colada jalapeño −MX$5.00");
  expect(printable("Descuento −MX$5.00 “especial”", true)).toBe('Descuento -MX$5.00 "especial"');
  expect(printable("Ñandú ☕", true)).toBe("Ñandú");
});

it.each(TICKET_FONTS)("renders a ticket-shaped PDF in %s, cut to its own length", async font => {
  const pdf = await ticketPdf(model, place, text, card, "https://table-tap-star.vercel.app/dashboard/bills?order=x", font);
  expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
  if (process.env.TICKET_SAMPLE_DIR) writeFileSync(`${process.env.TICKET_SAMPLE_DIR}/ticket-${font}.pdf`, pdf);
});

it("renders without a visit card or fiscal data", async () => {
  const pdf = await ticketPdf(model, { name: "Café" }, text, null, "https://x.test/");
  expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
});

it("embeds the invoice link as a clickable PDF annotation", async () => {
  const url = "https://example.test/r/sample/factura?t=signed.ticket";
  const pdf = await ticketPdf(model, place, text, null, "https://example.test", undefined, null,
    { label: "Request invoice", url });
  expect(pdf.toString("latin1")).toContain(`/URI (${url})`);
});

/** Every string the ticket draws, in order (both layout passes). */
async function drawn(m: ReceiptModel): Promise<string[]> {
  const spy = vi.spyOn(PDFDocument.prototype, "text");
  await ticketPdf(m, place, text, null, "https://x.test/");
  return spy.mock.calls.map(call => String(call[0]));
}
afterEach(() => { vi.restoreAllMocks(); });

it("prints the sales heading and metadata below the issuer and keeps the article count", async () => {
  const strings = await drawn(model);
  const heading = strings.indexOf("Ticket de venta");
  expect(strings[heading - 1]).toBe(place.regime);
  expect(strings.slice(heading, heading + 10)).toEqual([
    "Ticket de venta", model.saleType, "Folio", model.code, "ID de sesión", model.sessionCode,
    "Hora de entrada", model.orderedAt, "Fecha de impresión", model.printedAt,
  ]);
  expect(strings).toContain("No. de artículos: 6");
});

it("prints the counter sale line and omits the session row when absent", async () => {
  const strings = await drawn({ ...model, saleType: "Venta mostrador", sessionCode: null });
  expect(strings).toContain("Venta mostrador");
  expect(strings).not.toContain("ID de sesión");
});

it("prints the IVA inside the total right under it, without the tip (owner, 2026-11-12)", async () => {
  const strings = await drawn(model);
  // MX$630.00 of food in a MX$693.00 total: 630 − 630 / 1.16 = 86.90. The MX$63.00 tip carries none.
  const at = strings.indexOf("IVA 16% incluido");
  expect(at).toBeGreaterThan(0);
  expect(strings[at - 2]).toBe("TOTAL");
  expect(strings[at - 1]).toBe("$693.00 MXN");
  expect(strings[at + 1]).toBe("MX$86.90");
});

it("prints the border region's 8 %", async () => {
  const strings = await drawn({ ...model, vatParts: [{ rate: 8, base: 108 }] });
  expect(strings[strings.indexOf("IVA 8% incluido") + 1]).toBe("MX$8.00");
});

it.each([
  ["the order's saved rate is zero", [{ rate: 0, base: 630 }]],
  ["the saved rate is invalid", [{ rate: -1, base: 630 }]],
  ["no rate was read", null],
  ["the base is not known for certain", null],
] as const)("prints no IVA line when %s", async (_why, vatParts) => {
  const strings = await drawn({ ...model, vatParts: vatParts ? [...vatParts] : null });
  expect(strings.some(s => s.startsWith("IVA"))).toBe(false);
  expect(strings).toContain("$693.00 MXN");
});

it("prints one included amount per saved rate on a mixed-rate table", async () => {
  const strings = await drawn({ ...model, vatParts: [{ rate: 16, base: 116 }, { rate: 8, base: 108 }] });
  expect(strings[strings.indexOf("IVA 16% incluido") + 1]).toBe("MX$16.00");
  expect(strings[strings.indexOf("IVA 8% incluido") + 1]).toBe("MX$8.00");
});

it.each([
  { locale: "en" as const, heading: "Sales ticket", dineIn: "Dine in · Table 4", counter: "Counter sale",
    session: "Session ID", ordered: "Ordered at", printed: "Printed at" },
  { locale: "es" as const, heading: "Ticket de venta", dineIn: "Comer aquí · Mesa 4", counter: "Venta mostrador",
    session: "ID de sesión", ordered: "Hora de entrada", printed: "Fecha de impresión" },
])("localizes the sale type and both timestamps in $locale", ({ locale, heading, dineIn, counter, session, ordered, printed }) => {
  const t = (key: string, vars?: Record<string, string | number>) => translate(messagesFor(locale), key, vars);
  const where = { name: place.name, locale: locale === "en" ? "en-US" : "es-MX", timeZone: "America/Mexico_City" };
  const order: ReceiptOrder = { id: "1960abcd-1234-4567-89ab-cdef01234567", table_label: "4",
    session_id: "ab12cd34-1234-4567-89ab-cdef01234567", created_at: "2026-11-10T23:15:00Z",
    currency: "MXN", subtotal: 257, total: 257, items: [] };
  const now = new Date("2026-11-11T01:30:00Z");
  const date = (value: Date): string => value.toLocaleString(where.locale, {
    day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: where.timeZone,
  });
  const laterOrder = { ...order, id: "second", created_at: now.toISOString() };
  expect(receiptModel([order, laterOrder], where, t, undefined, now)).toMatchObject({
    sessionCode: "SES-AB12CD", saleType: dineIn, orderedAt: date(new Date(order.created_at)), printedAt: date(now),
  });
  expect(receiptModel([{ ...order, table_label: null, session_id: null }], where, t, undefined, now))
    .toMatchObject({ saleType: counter, sessionCode: null });
  const payment = { id: "payment", amount: 100, tip: 0, currency: "MXN", created_at: laterOrder.created_at, slots: [0] };
  expect(receiptModel([order], where, t, payment, now)).toMatchObject({ sessionCode: null, orderedAt: date(now) });
  expect(ticketText(t)).toMatchObject({ heading, sessionId: session, orderedAt: ordered, printedAt: printed });
});
