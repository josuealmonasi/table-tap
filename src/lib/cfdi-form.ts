import { isCfdiInvoiceUse, isCfdiRegime } from "@/lib/cfdi-catalogs";
import { CFDI_POSTAL_CODE, CFDI_RFC, validCfdiAmount, validCfdiDate, validCfdiEmail, validCfdiText } from "@/lib/cfdi-fields";
import { isDinerCurrency } from "@/lib/diner-currency";
import { normalizeEmail } from "@/lib/email";
import type { Locale } from "@/lib/i18n";

interface CfdiFormTarget {
  restaurantId: string;
  locale: Locale;
  ticketToken?: string;
}

export function validateCfdiForm(form: FormData, target: CfdiFormTarget) {
  const value = (field: string) => String(form.get(field) ?? "").trim();
  const rfc = value("rfc").toUpperCase();
  const legalName = value("legalName");
  const fiscalCp = value("fiscalCp");
  const regimen = value("regimen");
  const uso = value("uso");
  const email = normalizeEmail(value("email"));
  const { restaurantId, locale, ticketToken } = target;
  const common = { restaurantId, locale, rfc, legalName, fiscalCp, regimen, uso, email, reportStatus: true };
  const errors: Record<string, string> = {};

  if (!CFDI_RFC.test(rfc)) errors.rfc = "factura.invalidRfc";
  if (!validCfdiText(legalName, 300)) errors.legalName = "factura.invalidName";
  if (!CFDI_POSTAL_CODE.test(fiscalCp)) errors.fiscalCp = "factura.invalidCp";
  if (!isCfdiRegime(regimen)) errors.regimen = "factura.choose";
  if (!isCfdiInvoiceUse(uso)) errors.uso = "factura.choose";
  if (!validCfdiEmail(email)) errors.email = "receipt.badEmail";
  if (ticketToken) {
    return { errors, body: { ...common, source: "ticket", ticketToken } };
  }

  const folio = value("folio");
  const purchaseDate = value("purchaseDate");
  const currency = value("currency");
  const rawAmount = value("amount").replace(",", ".");
  const amount = Number(rawAmount);
  if (!validCfdiText(folio, 64)) errors.folio = "factura.invalidFolio";
  if (!validCfdiDate(purchaseDate)) errors.purchaseDate = "factura.invalidDate";
  if (!/^\d+(?:\.\d{1,2})?$/.test(rawAmount) || !validCfdiAmount(amount)) errors.amount = "factura.invalidAmount";
  if (!isDinerCurrency(currency)) errors.currency = "factura.choose";
  return { errors, body: { ...common, source: "manual", folio, purchaseDate, amount, currency } };
}
