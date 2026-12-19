import { escapeHtml } from "@/lib/html";
import { DEFAULT_LOCALE, isLocale, messagesFor, translate } from "@/lib/i18n";

export interface PickupReadyMailInput {
  ref: string;
  restaurant: string;
  /** The tracker: the order's own page. */
  link: string;
  /** The customer's language when they ordered; null means the restaurant's (Spanish). */
  locale: string | null;
}

/** The short "your order is ready" email, in the customer's language. */
export function pickupReadyMail(m: PickupReadyMailInput): { subject: string; text: string; html: string } {
  const locale = isLocale(m.locale) ? m.locale : DEFAULT_LOCALE;
  const t = (key: string) => translate(messagesFor(locale), key, { ref: m.ref, restaurant: m.restaurant });
  const heading = t("pickupReady.heading");
  const body = t("pickupReady.body");
  const track = t("pickupReady.track");
  const footer = t("pickupReady.footer");
  return {
    subject: t("pickupReady.subject"),
    text: `${heading}\n\n${body}\n\n${track}: ${m.link}\n\n${footer}`,
    html: `<div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;max-width:480px;margin:0 auto;padding:24px;color:#16211C">`
      + `<p style="font-size:18px;font-weight:600">${escapeHtml(heading)}</p><p>${escapeHtml(body)}</p>`
      + `<p><a href="${escapeHtml(m.link)}" style="display:inline-block;padding:10px 16px;background:#0e6e6e;color:#fff;border-radius:8px;text-decoration:none">${escapeHtml(track)}</a></p>`
      + `<p style="font-size:12px;color:#5b6660">${escapeHtml(footer)}</p></div>`,
  };
}
