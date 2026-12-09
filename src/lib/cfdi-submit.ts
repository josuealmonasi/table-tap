import { normalizeEmail } from "@/lib/email";
import { isLocale } from "@/lib/i18n";
import { receiptCents } from "@/lib/receipt-amount";
import { canonicalUuid } from "@/lib/uuid";
import { verifyCfdiTicketToken } from "@/lib/cfdi-ticket-token";

// Match PostgreSQL's character limits and reject characters it cannot store.
function validText(value: string, max: number): boolean {
  return value.length > 0 && value.length <= 2 * max
    && !/[\0\p{Surrogate}]/u.test(value) && Array.from(value).length <= max;
}

function validDate(value: unknown): value is string {
  if (typeof value !== "string" || value.length !== 10
    || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith("0000")) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function cfdiSubmitArgs(body: Record<string, unknown> | null) {
  if (!body) return null;
  const { source, fiscalCp, regimen, uso, locale, ticketToken, orderIds, purchaseDate, amount, currency } = body;
  const restaurantId = canonicalUuid(body.restaurantId);
  if (!restaurantId || (source !== "ticket" && source !== "manual")
    || typeof locale !== "string" || !isLocale(locale) || orderIds !== undefined) return null;

  const rfc = typeof body.rfc === "string" ? body.rfc.trim().toUpperCase() : "";
  const name = typeof body.legalName === "string" ? body.legalName.trim() : "";
  if (!/^[A-Z\u00d1&]{3,4}[0-9]{6}[A-Z0-9]{3}$/.test(rfc) || !validText(name, 300)
    || typeof fiscalCp !== "string" || !/^[0-9]{5}$/.test(fiscalCp)
    || typeof regimen !== "string" || !/^[0-9]{3}$/.test(regimen)
    || typeof uso !== "string" || !/^[A-Z]{1,2}[0-9]{2}$/.test(uso)) return null;

  if (body.email != null && typeof body.email !== "string") return null;
  const email = typeof body.email === "string" ? normalizeEmail(body.email) : "";
  if (email && (!validText(email, 254) || !/^[^@\s]+@[^@\s]+$/.test(email))) return null;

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
  if (ticketToken !== undefined || !validText(folio, 64) || !validDate(purchaseDate)
    || typeof amount !== "number" || amount <= 0 || amount > 10_000_000 || receiptCents(amount) / 100 !== amount
    || typeof currency !== "string" || !/^[A-Z]{3}$/.test(currency)) return null;
  return { ...common, p_order_ids: null, p_folio: folio, p_purchase_date: purchaseDate, p_amount: amount, p_currency: currency };
}
