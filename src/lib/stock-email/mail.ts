import { dateLocale } from "@/lib/format";
import { escapeHtml as h } from "@/lib/html";
import { messagesFor, translate, type Locale } from "@/lib/i18n";
import type { Mail } from "@/lib/mail";
import { CONFIRM_DAYS } from "@/lib/digest-recipients";
import type { StockProjection } from "./projection";

export function stockEmailMail(
  stock: { products: StockProjection[]; ingredients: StockProjection[] },
  { restaurant, locale, stop, oneClick }: { restaurant: string; locale: Locale; stop: string; oneClick: string },
): Omit<Mail, "to"> {
  const messages = messagesFor(locale);
  const t = (key: string, vars?: Record<string, string>) => translate(messages, `stockEmailMail.${key}`, vars);
  const number = new Intl.NumberFormat(dateLocale(locale), { maximumFractionDigits: 2 });
  const date = new Intl.DateTimeFormat(dateLocale(locale), { timeZone: "UTC", day: "numeric", month: "long", year: "numeric" });
  const columns = ["name", "onHand", "perDay", "daysLeft", "purchase"].map(key => t(key));
  const sections = (["products", "ingredients"] as const).filter(key => stock[key].length).map(key => ({
    title: t(key),
    rows: stock[key].map(item => {
      const qty = (value: number) => `${number.format(value)} ${t(`unit.${item.unit}`)}`;
      return [
        item.name, item.onHand === null ? t("unknown") : qty(item.onHand), qty(item.avgDaily),
        item.daysLeft === null ? "—" : number.format(item.daysLeft),
        item.noRecentUse ? t("noUse") : item.buyBy
          ? t("buyBy", { date: date.format(new Date(`${item.buyBy}T00:00:00Z`)) }) : "—",
      ];
    }),
  }));
  const subject = t("subject", { restaurant });
  const cellStyle = "padding:7px 4px;text-align:left;border-bottom:1px solid #e4e4e7;";
  const tables = sections.map(({ title, rows }) => `<h2 style="font-size:15px;color:#111113">${h(title)}</h2>
    <table width="100%" cellspacing="0" style="font-size:13px;margin-bottom:20px"><thead><tr>
      ${columns.map(value => `<th scope="col" style="${cellStyle}">${h(value)}</th>`).join("")}</tr></thead>
      <tbody>${rows.map(row => `<tr>${row.map(value => `<td style="${cellStyle}">${h(value)}</td>`).join("")}</tr>`).join("")}</tbody>
    </table>`).join("");
  const html = `<!doctype html><html lang="${h(locale)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
    <body style="margin:0;padding:16px 12px 40px;background:#f4f4f5;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#3a3a3f">
    <div style="max-width:560px;margin:auto;padding:24px;background:#ffffff;border-radius:12px">
      <p style="font-weight:700;color:#0e6e6e">TableTap</p><h1 style="font-size:22px;color:#111113">${h(subject)}</h1>
      ${tables || `<p>${h(t("empty"))}</p>`}
      <p style="font-size:12px"><a href="${h(stop)}" style="color:#6b6b72">${h(t("stop"))}</a></p>
    </div></body></html>`;
  const lines = sections.flatMap(({ title, rows }) => ["", title, columns.join(" · "), ...rows.map(row => row.join(" · "))]);
  const text = ["TableTap", subject, ...(lines.length ? lines : ["", t("empty")]), "", t("stop"), stop].join("\n");
  return { subject, html, text, headers: { "List-Unsubscribe": `<${oneClick}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" } };
}

export function stockConfirmationMail(restaurant: string, link: string, locale: Locale): Omit<Mail, "to"> {
  const t = (key: string) => translate(messagesFor(locale), `stockEmailMail.${key}`, { restaurant, days: CONFIRM_DAYS });
  const intro = t("confirmIntro");
  const button = t("confirmButton");
  const ignore = t("confirmIgnore");
  return {
    subject: t("confirmSubject"),
    text: `${intro}\n\n${button}: ${link}\n\n${ignore}`,
    html: `<div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;max-width:480px;margin:0 auto;padding:24px;color:#16211C">
      <p>${h(intro)}</p>
      <p><a href="${h(link)}" style="display:inline-block;padding:10px 16px;background:#0e6e6e;color:#fff;border-radius:8px;text-decoration:none">${h(button)}</a></p>
      <p style="color:#6b6b72;font-size:13px">${h(ignore)}</p></div>`,
  };
}
