import { normalizeEmail } from "@/lib/email";
import { isLocale } from "@/lib/i18n";
import { CFDI_POSTAL_CODE, CFDI_RFC, validCfdiAmount, validCfdiDate, validCfdiEmail, validCfdiText } from "@/lib/cfdi-fields";
import { canonicalUuid } from "@/lib/uuid";
import { verifyCfdiTicketToken } from "@/lib/cfdi-ticket-token";

export function cfdiSubmitArgs(body: Record<string, unknown> | null) {
  if (!body) return null;
  const { source, fiscalCp, regimen, uso, locale, ticketToken, orderIds, purchaseDate, amount, currency } = body;
  const restaurantId = canonicalUuid(body.restaurantId);
  if (!restaurantId || (source !== "ticket" && source !== "manual")
    || typeof locale !== "string" || !isLocale(locale) || orderIds !== undefined) return null;

  const rfc = typeof body.rfc === "string" ? body.rfc.trim().toUpperCase() : "";
  const name = typeof body.legalName === "string" ? body.legalName.trim() : "";
  if (!CFDI_RFC.test(rfc) || !validCfdiText(name, 300)
    || typeof fiscalCp !== "string" || !CFDI_POSTAL_CODE.test(fiscalCp)
    || typeof regimen !== "string" || !/^[0-9]{3}$/.test(regimen)
    || typeof uso !== "string" || !/^[A-Z]{1,2}[0-9]{2}$/.test(uso)) return null;

  if (body.email != null && typeof body.email !== "string") return null;
  const email = typeof body.email === "string" ? normalizeEmail(body.email) : "";
  if (!validCfdiEmail(email)) return null;

  const common = {
    p_restaurant: restaurantId, p_source: source, p_rfc: rfc, p_legal_name: name, p_fiscal_cp: fiscalCp,
    p_regimen: regimen, p_uso: uso, p_email: email || null, p_locale: locale, p_actor: "customer",
  };
  if (source === "ticket") {
    if ([body.folio, purchaseDate, amount, currency].some(value => value !== undefined)) return null;
    const ticket = verifyCfdiTicketToken(ticketToken);
    if (!ticket || ticket.restaurantId !== restaurantId) return null;
    return { ...common, p_order_ids: ticket.orderIds, p_folio: null, p_purchase_date: null, p_amount: null, p_currency: null };
  }

  const folio = typeof body.folio === "string" ? body.folio.trim() : "";
  if (ticketToken !== undefined || !validCfdiText(folio, 64) || !validCfdiDate(purchaseDate)
    || !validCfdiAmount(amount)
    || typeof currency !== "string" || !/^[A-Z]{3}$/.test(currency)) return null;
  return { ...common, p_order_ids: null, p_folio: folio, p_purchase_date: purchaseDate, p_amount: amount, p_currency: currency };
}
