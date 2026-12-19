import { describe, expect, it } from "vitest";
import { CFDI_INVOICE_USES, CFDI_REGIMES, isCfdiInvoiceUse, isCfdiRegime } from "@/lib/cfdi-catalogs";
import { LOCALES, messagesFor, translate } from "@/lib/i18n";

describe("CFDI 4.0 invoice catalogs", () => {
  it("includes the current regimes and rejects unknown keys", () => {
    expect(CFDI_REGIMES).toEqual([
      "601", "603", "605", "606", "607", "608", "610", "611", "612", "614",
      "615", "616", "620", "621", "622", "623", "624", "625", "626",
    ]);
    expect(isCfdiRegime("626")).toBe(true);
    expect(isCfdiRegime("999")).toBe(false);
  });

  it("covers sale invoice uses and excludes payroll, payment and retired keys", () => {
    expect(new Set(CFDI_INVOICE_USES).size).toBe(22);
    for (const code of ["G03", "I08", "D10", "S01"]) expect(isCfdiInvoiceUse(code)).toBe(true);
    for (const code of ["CP01", "CN01", "P01", "g03", "Z99"]) expect(isCfdiInvoiceUse(code)).toBe(false);
  });

  it.each(LOCALES)("has a localized label for every option in %s", locale => {
    const { factura } = messagesFor(locale);
    for (const [catalog, codes] of [["regimes", CFDI_REGIMES], ["uses", CFDI_INVOICE_USES]] as const) {
      expect(Object.keys(factura[catalog]).sort()).toEqual([...codes].sort());
      for (const code of codes) {
        const key = `factura.${catalog}.${code}`;
        expect(translate(messagesFor(locale), key)).not.toBe(key);
      }
    }
  });
});
