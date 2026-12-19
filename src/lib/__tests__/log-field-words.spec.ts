import { describe, expect, it } from "vitest";
import { messagesFor, translate } from "@/lib/i18n";
import { legacyLogFields, logFieldWords } from "@/lib/log-field-words";

const tEs = (key: string) => translate(messagesFor("es"), key);
const tEn = (key: string) => translate(messagesFor("en"), key);
const words = (detail: string, t = tEs, locale = "es") =>
  Object.entries(legacyLogFields(detail)!).map(([k, v]) => logFieldWords(k, v, t, locale)).join(" · ");

describe("an activity row's fields, in the reader's words", () => {
  it("reads the settings route's own format", () => {
    expect(words("tax_pct: 16, tax_show_breakdown: true")).toBe("IVA (%): 16 · Desglose de IVA en el ticket: Sí");
    expect(words("allow_pay_later: false", tEn, "en")).toBe("Pay at the end: No");
    expect(words("print_token: rotated")).toBe("Enlace de impresión: renovado");
  });

  it("names a private fiscal field without its value", () => {
    expect(words("rfc, legal_name")).toBe("RFC · Razón social");
  });

  it("keeps a value with a comma in it whole", () => {
    expect(legacyLogFields("name: Tacos, Tortas y Más, currency: MXN")).toEqual({ name: "Tacos, Tortas y Más", currency: "MXN" });
  });

  it("leaves text that is not fields alone", () => {
    expect(legacyLogFields("Mesa 4 · 2 pedidos")).toBeNull();
    expect(legacyLogFields("table=4")).toBeNull();
  });

  it("labels loyalty and admin fields, plans and dates", () => {
    expect(logFieldWords("goal", "8", tEs, "es")).toBe("Meta de visitas: 8");
    expect(logFieldWords("plan", "carta→casa", tEs, "es")).toBe("Plan: Carta → Casa");
    expect(logFieldWords("by", "platform admin", tEs, "es")).toBe("Por: Admin de plataforma");
    expect(logFieldWords("extend_until", "2027-01-15T05:59:59.000Z", tEn, "en")).toBe("Extended until: Jan 14, 2027");
  });

  it("never shows a column name, even for a field with no label yet", () => {
    expect(logFieldWords("brand_new_switch", "true", tEs, "es")).toBe("Brand new switch: Sí");
  });
});
