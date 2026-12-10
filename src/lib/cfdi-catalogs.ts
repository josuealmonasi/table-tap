// Tax regime and invoice use codes from SAT CFDI 4.0 Annex 20.
export const CFDI_REGIMES = [
  "601", "603", "605", "606", "607", "608", "610", "611", "612", "614",
  "615", "616", "620", "621", "622", "623", "624", "625", "626",
] as const;

// CP01 and CN01 are reserved for payment and payroll documents.
export const CFDI_INVOICE_USES = [
  "G01", "G02", "G03", "I01", "I02", "I03", "I04", "I05", "I06", "I07", "I08",
  "D01", "D02", "D03", "D04", "D05", "D06", "D07", "D08", "D09", "D10", "S01",
] as const;

export function isCfdiRegime(code: string): boolean {
  return CFDI_REGIMES.some(regime => regime === code);
}

export function isCfdiInvoiceUse(code: string): boolean {
  return CFDI_INVOICE_USES.some(use => use === code);
}
